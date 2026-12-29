import { useCallback, useEffect, useRef, useState } from 'react';

import { rewardKey } from '@/lib/economy';
import type { Quality } from '@/lib/connection';
import { clockOffset, initialRoomState, myStanding, remainingMs, startsInMs, type GoneReason, type RoomState } from '@/lib/roomClient';
import { openRoomSession, type PendingAnswer, type RoomLink, type RoomSession } from '@/lib/roomSession';
import { getApi, isLive, type ClientMessage, type RoomSnapshot } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useWallet } from '@/store/useWalletStore';

/** `gone`: the room cannot be rejoined (see `gone` for why). `offline`: still reconnecting, after several failures; `retry` tries at once. */
export type RoomStatus = RoomLink | 'gone';

/** Tells this run of the app apart from the same account on another phone. */
const INSTANCE = Math.random().toString(36).slice(2);
const JOIN: ClientMessage = { type: 'join', compact: true, roster: true, instance: INSTANCE };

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
  /** Milliseconds until the countdown starts the game, on the server's clock. Null when the host has set none. */
  startsIn: number | null;
  /** The server knows start countdowns. An older one doesn't. */
  canCountDown: boolean;
  /** Measured in the lobby. Null until the first answer. */
  quality: Quality | null;
  /** Your pick for the current question, kept and sent again after a drop until the server confirms it. */
  pendingPick: number | null;
  start(): void;
  /** Host only: start by itself in this many seconds. 0 cancels. */
  countdown(seconds: number): void;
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
  const [link, setLink] = useState<RoomLink>('connecting');
  const [pending, setPending] = useState<PendingAnswer | null>(null);
  const [quality, setQuality] = useState<Quality | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const session = useRef<RoomSession | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const opened = openRoomSession({
      connect: (listener) => getApi().rooms.connect(code, listener),
      join: JOIN,
      onRoom: setRoom,
      onLink: setLink,
      onPending: setPending,
      onQuality: setQuality,
      // Any signed-in call renews an expired access token. This one costs the server least.
      onUnauthorized: () => void getApi().rooms.lookup(code).catch(() => undefined),
    });
    session.current = opened;
    return () => {
      opened.stop();
      session.current = null;
    };
  }, [code]);

  const snapshot = room.snapshot;
  useEffect(() => {
    if (snapshot) recordFinal(snapshot);
  }, [snapshot]);

  const serverNow = now + clockOffset(room.clockSamples);
  const pendingPick = snapshot && pending && pending.gameId === snapshot.gameId && pending.index === snapshot.index && !snapshot.yours[snapshot.index] ? pending.pick : null;

  return {
    status: room.gone ? 'gone' : link,
    snapshot,
    gone: room.gone,
    notice: room.notice,
    serverNow,
    remaining: snapshot ? remainingMs(snapshot, serverNow) : 0,
    isHost: !!snapshot && snapshot.hostId === snapshot.you,
    startsIn: snapshot ? startsInMs(snapshot, serverNow) : null,
    canCountDown: snapshot?.startsAtServer !== undefined,
    quality,
    pendingPick,
    countdown: useCallback((seconds: number) => session.current?.send({ type: 'countdown', seconds }), []),
    start: useCallback(() => session.current?.send({ type: 'start' }), []),
    answer: useCallback((pick: number) => session.current?.answer(pick), []),
    kick: useCallback((playerId: string) => session.current?.send({ type: 'kick', playerId }), []),
    leave: useCallback(() => session.current?.leave(), []),
    retry: useCallback(() => session.current?.retry(), []),
    playHere: useCallback(() => session.current?.playHere(), []),
  };
}
