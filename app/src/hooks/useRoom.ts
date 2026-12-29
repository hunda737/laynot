import { useCallback, useEffect, useRef, useState } from 'react';

import { rewardKey } from '@/lib/economy';
import { clockOffset, initialRoomState, myStanding, RECONNECT_DELAYS_MS, reduceRoom, remainingMs, type GoneReason, type RoomState } from '@/lib/roomClient';
import { getApi, isLive, type ClientMessage, type RoomConnection, type RoomSnapshot } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useWallet } from '@/store/useWalletStore';

/** `gone`: the room cannot be rejoined (see `gone` for why). `offline`: reconnecting gave up; `retry` tries again. */
export type RoomStatus = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'gone';

type Link = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** Refusals after which the server hangs up for good, so the app must not reconnect. */
const TERMINAL_ERRORS: string[] = ['room_not_found', 'room_full', 'room_started', 'kicked'];

/** Tells this run of the app apart from the same account on another phone. */
const INSTANCE = Math.random().toString(36).slice(2);
const JOIN: ClientMessage = { type: 'join', compact: true, instance: INSTANCE };

/** Games already recorded in this session, so a remount or a resume cannot record one twice. */
const recorded = new Set<string>();

/** Record a finished game once: stats, then coins under the game's own key. */
function recordFinal(s: RoomSnapshot): void {
  if (s.phase !== 'final') return;
  const key = rewardKey('room', s.gameId, s.you);
  const game = useGame.getState();
  // The paid-keys list survives a restart, so it also stops a resume after a reload from counting the game twice.
  if (recorded.has(s.gameId) || game.rewardsPaid.includes(key)) return;
  recorded.add(s.gameId);
  const me = myStanding(s);
  if (!me) return;
  game.finishLiveRoom(me.score, me.rank);
  // Live: the server pays room coins through the wallet, so only re-read it. Demo pays on this phone.
  if (isLive()) void useWallet.getState().refresh();
  else if (s.coins) game.grantReward(key, s.coins);
}

export interface RoomHandle {
  status: RoomStatus;
  snapshot: RoomSnapshot | null;
  gone: GoneReason | null;
  /** A refusal that does not end the game, such as "only the host can start". Cleared by the next snapshot. */
  notice: string | null;
  /** The server's clock now, from the last few snapshots. Re-renders about five times a second. */
  serverNow: number;
  /** Milliseconds left in the current phase on the server's clock. */
  remaining: number;
  isHost: boolean;
  /** The pick you just sent for the current question, shown until the server's snapshot confirms it. */
  pendingPick: number | null;
  start(): void;
  answer(pick: number): void;
  kick(playerId: string): void;
  /** Tell the server you are leaving, then disconnect. Do this before navigating away. */
  leave(): void;
  retry(): void;
  /** Take the game back after another phone on this account joined. */
  playHere(): void;
}

/**
 * One room, live. It joins, follows the server's snapshots, reconnects with the same code after a
 * drop (the server resumes the same player), keeps the server's clock, and records the result once.
 * It only talks to `getApi().rooms`, so it cannot tell the on-phone fake from a real socket.
 */
export function useRoom(code: string): RoomHandle {
  const [room, setRoom] = useState<RoomState>(initialRoomState);
  const [link, setLink] = useState<Link>('connecting');
  const [pending, setPending] = useState<{ gameId: string; index: number; pick: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const control = useRef<{ send(m: ClientMessage): void; retry(): void; playHere(): void; leave(): void } | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let conn: RoomConnection | null = null;
    let generation = 0;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let over = false; // the room is gone or the player left: never reconnect

    const open = () => {
      if (stopped || over) return;
      const mine = ++generation;
      let opened = false;
      let c: RoomConnection | null = null;
      c = getApi().rooms.connect(code, {
        onOpen: () => {
          if (mine !== generation) return;
          opened = true;
          c?.send(JOIN);
        },
        onMessage: (m) => {
          if (mine !== generation) return;
          if (m.type === 'state') {
            attempt = 0;
            setLink('live');
          } else if (m.type === 'closed' || m.type === 'kicked' || (m.type === 'error' && TERMINAL_ERRORS.includes(m.code))) {
            // A closed room, a kick or a refusal ends the visit; the reducer records why.
            over = true;
          }
          setRoom((s) => reduceRoom(s, m, Date.now()));
        },
        onClose: ({ clean }) => {
          if (mine !== generation || stopped) return;
          if (clean || over) return;
          if (attempt < RECONNECT_DELAYS_MS.length) {
            setLink('reconnecting');
            timer = setTimeout(open, RECONNECT_DELAYS_MS[attempt++]);
          } else {
            setLink('offline');
          }
        },
      });
      conn = c;
      // A connection that opened before `connect` returned (an instant transport) still has to join.
      if (opened) c.send(JOIN);
    };

    control.current = {
      send: (m) => conn?.send(m),
      retry: () => {
        if (over) return;
        attempt = 0;
        if (timer) clearTimeout(timer);
        conn?.close();
        setLink('connecting');
        open();
      },
      playHere: () => {
        over = false;
        attempt = 0;
        if (timer) clearTimeout(timer);
        conn?.close();
        setRoom(initialRoomState);
        setLink('connecting');
        open();
      },
      leave: () => {
        over = true;
        conn?.send({ type: 'leave' });
        conn?.close();
        conn = null;
      },
    };
    open();
    return () => {
      stopped = true;
      generation++;
      if (timer) clearTimeout(timer);
      conn?.close();
      control.current = null;
    };
  }, [code]);

  const snapshot = room.snapshot;
  useEffect(() => {
    if (snapshot) recordFinal(snapshot);
  }, [snapshot]);

  const serverNow = now + clockOffset(room.clockSamples);
  const pendingPick = snapshot && pending && pending.gameId === snapshot.gameId && pending.index === snapshot.index && !snapshot.yours[snapshot.index] ? pending.pick : null;

  const answer = useCallback(
    (pick: number) => {
      const s = room.snapshot;
      if (!s || s.phase !== 'question' || s.yours[s.index] || pendingPick !== null) return;
      setPending({ gameId: s.gameId, index: s.index, pick });
      // How long the phone saw the question for, on the server's clock. The server checks it.
      const clientMs = Math.max(0, Date.now() + clockOffset(room.clockSamples) - s.startedAtServer);
      control.current?.send({ type: 'answer', index: s.index, pick, clientMs });
    },
    [room.snapshot, room.clockSamples, pendingPick],
  );

  return {
    status: room.gone ? 'gone' : link,
    snapshot,
    gone: room.gone,
    notice: room.notice,
    serverNow,
    remaining: snapshot ? remainingMs(snapshot, serverNow) : 0,
    isHost: !!snapshot && snapshot.hostId === snapshot.you,
    pendingPick,
    start: useCallback(() => control.current?.send({ type: 'start' }), []),
    answer,
    kick: useCallback((playerId: string) => control.current?.send({ type: 'kick', playerId }), []),
    leave: useCallback(() => control.current?.leave(), []),
    retry: useCallback(() => control.current?.retry(), []),
    playHere: useCallback(() => control.current?.playHere(), []),
  };
}
