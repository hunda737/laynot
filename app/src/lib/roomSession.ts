import type { ClientMessage, RoomConnection, RoomListener, ServerMessage } from '@/services/api/contracts';
import { LIVE_TIME_MS } from './live';
import { clockOffset, initialRoomState, JOIN_TIMEOUT_MS, OFFLINE_AFTER, reconnectDelay, reduceRoom, type RoomState } from './roomClient';

/** `offline`: several tries in a row have failed. It is still trying; `retry` tries at once. */
export type RoomLink = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** An answer the server has not confirmed yet. */
export interface PendingAnswer {
  gameId: string;
  index: number;
  pick: number;
  /** How long the question had been showing when the player tapped. Sending it again does not change it. */
  clientMs: number;
}

export interface RoomSessionOptions {
  connect(listener: RoomListener): RoomConnection;
  join: ClientMessage;
  onRoom(room: RoomState): void;
  onLink(link: RoomLink): void;
  onPending(pending: PendingAnswer | null): void;
  /** The server turned the access token down. Get a new one before the next try. */
  onUnauthorized?(): void;
}

export interface RoomSession {
  send(message: ClientMessage): void;
  answer(pick: number): void;
  retry(): void;
  playHere(): void;
  leave(): void;
  stop(): void;
}

/** Refusals after which the server hangs up for good, so the app must not reconnect. */
const TERMINAL_ERRORS: string[] = ['room_not_found', 'room_full', 'room_started', 'kicked'];

/**
 * One player's connection to a room, across drops. It joins, keeps reconnecting until the room is gone or
 * the player leaves, and holds an answer until the server confirms it or the question ends.
 */
export function openRoomSession(opts: RoomSessionOptions): RoomSession {
  let room: RoomState = initialRoomState;
  let pending: PendingAnswer | null = null;
  let conn: RoomConnection | null = null;
  let generation = 0;
  let joined = false; // the current connection has had a snapshot, so the server will take messages on it
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null; // the next try, or the limit on this one
  let over = false; // the room is gone, the player left, or the screen closed: never reconnect

  const setRoom = (next: RoomState) => {
    room = next;
    opts.onRoom(room);
  };
  const setPending = (next: PendingAnswer | null) => {
    if (next === pending) return;
    pending = next;
    opts.onPending(pending);
  };
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  /** Drop the current connection. Whatever it still says is ignored. */
  const hangUp = () => {
    generation++;
    joined = false;
    clearTimer();
    conn?.close();
    conn = null;
  };
  const sendPending = () => {
    if (pending && joined) conn?.send({ type: 'answer', index: pending.index, pick: pending.pick, clientMs: pending.clientMs });
  };

  const failed = () => {
    hangUp();
    opts.onLink(attempt < OFFLINE_AFTER ? 'reconnecting' : 'offline');
    timer = setTimeout(open, reconnectDelay(attempt++));
  };

  const receive = (m: ServerMessage) => {
    if (m.type === 'error' && m.code === 'unauthorized') {
      opts.onUnauthorized?.();
      return; // The server hangs up next, and the app tries again.
    }
    if (m.type === 'closed' || m.type === 'kicked' || (m.type === 'error' && TERMINAL_ERRORS.includes(m.code))) {
      // A closed room, a kick or a refusal ends the visit; the reducer records why.
      over = true;
      clearTimer();
      setPending(null);
    } else if (m.type === 'error' && pending && ['already_answered', 'too_late', 'bad_answer'].includes(m.code)) {
      setPending(null);
      if (m.code === 'already_answered') return; // An earlier copy got through. Nothing went wrong.
    }
    setRoom(reduceRoom(room, m, Date.now()));
    if (m.type !== 'state') return;

    if (pending && (m.gameId !== pending.gameId || m.phase !== 'question' || m.index !== pending.index || m.yours[m.index])) setPending(null);
    if (joined) return;
    joined = true;
    attempt = 0;
    clearTimer();
    opts.onLink('live');
    sendPending(); // The last connection may have died with the answer on it.
  };

  const open = () => {
    if (over) return;
    hangUp();
    const mine = generation;
    let opened = false;
    let c: RoomConnection | null = null;
    // A connection can hang without ever failing. Give up on it and try a new one.
    timer = setTimeout(failed, JOIN_TIMEOUT_MS);
    c = opts.connect({
      onOpen: () => {
        if (mine !== generation) return;
        opened = true;
        c?.send(opts.join);
      },
      onMessage: (m) => {
        if (mine === generation) receive(m);
      },
      onClose: ({ clean }) => {
        if (mine !== generation) return;
        if (clean || over) clearTimer();
        else failed();
      },
    });
    conn = c;
    // A connection that opened before `connect` returned (an instant transport) still has to join.
    if (opened) c.send(opts.join);
  };

  const restart = () => {
    attempt = 0;
    opts.onLink('connecting');
    open();
  };

  open();

  return {
    send: (m) => conn?.send(m),
    answer: (pick) => {
      const s = room.snapshot;
      if (over || !s || s.phase !== 'question' || s.yours[s.index] || pending) return;
      // How long the phone saw the question for, on the server's clock. The server checks it.
      const clientMs = Math.max(0, Date.now() + clockOffset(room.clockSamples) - s.startedAtServer);
      if (clientMs > LIVE_TIME_MS) return; // Time is up: the server is only waiting for answers tapped before.
      setPending({ gameId: s.gameId, index: s.index, pick, clientMs });
      sendPending();
    },
    retry: () => {
      if (!over) restart();
    },
    playHere: () => {
      over = false;
      setPending(null);
      setRoom(initialRoomState);
      restart();
    },
    leave: () => {
      over = true;
      setPending(null);
      conn?.send({ type: 'leave' });
      hangUp();
    },
    stop: () => {
      over = true;
      hangUp();
    },
  };
}
