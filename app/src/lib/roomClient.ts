import type { RoomClosedReason, RoomErrorCode, RoomPlayerView, RoomSnapshot, ServerMessage } from '@/services/api/contracts';

/** How many recent clock samples are kept. */
const SAMPLES = 8;

/** Why a player can no longer be in the room. */
export type GoneReason = 'not_found' | 'full' | 'started' | 'kicked' | 'host_left' | 'admin' | 'expired' | 'replaced';

export interface RoomState {
  snapshot: RoomSnapshot | null;
  /** `serverNow - receivedAt` for the last few messages that carried the server's time. */
  clockSamples: number[];
  gone: GoneReason | null;
  /** A refusal that does not end the game, such as "only the host can start". */
  notice: RoomErrorCode | null;
}

export const initialRoomState: RoomState = { snapshot: null, clockSamples: [], gone: null, notice: null };

/**
 * How far the server's clock is ahead of the phone's. Each snapshot tells the phone the server's
 * time; the time it took to arrive only ever makes the sample smaller, so the best estimate is the
 * largest of the recent samples.
 */
export function clockOffset(samples: readonly number[]): number {
  return samples.length === 0 ? 0 : Math.max(...samples.slice(-SAMPLES));
}

const GONE_BY_ERROR: Partial<Record<RoomErrorCode, GoneReason>> = {
  room_not_found: 'not_found',
  room_full: 'full',
  room_started: 'started',
  kicked: 'kicked',
};

const GONE_BY_CLOSE: Record<RoomClosedReason, GoneReason> = { host_left: 'host_left', admin: 'admin', expired: 'expired', replaced: 'replaced' };

const withSample = (samples: readonly number[], serverNow: number, receivedAt: number) => [...samples, serverNow - receivedAt].slice(-SAMPLES);

/** The list with some players gone and others added or updated. The same change twice gives the same list. */
export function applyPlayers(list: readonly RoomPlayerView[], set: readonly RoomPlayerView[], left: readonly string[]): RoomPlayerView[] {
  const gone = new Set(left);
  const byId = new Map(list.filter((p) => !gone.has(p.id)).map((p) => [p.id, p]));
  for (const p of set) byId.set(p.id, p); // a Map keeps the place of an id it already has, and adds new ones last
  return [...byId.values()];
}

/** Apply one server message. `receivedAt` is the phone's own clock when it arrived. */
export function reduceRoom(state: RoomState, message: ServerMessage, receivedAt: number): RoomState {
  switch (message.type) {
    case 'state':
      return {
        ...state,
        snapshot: message,
        clockSamples: withSample(state.clockSamples, message.serverNow, receivedAt),
        notice: null,
      };
    case 'answered': {
      const room = state.snapshot;
      if (!room || room.phase !== 'question' || room.index !== message.index) return state;
      const ids = new Set(message.ids);
      return { ...state, snapshot: { ...room, players: room.players.map((p) => (ids.has(p.id) ? { ...p, answered: true } : p)) } };
    }
    case 'players': {
      const room = state.snapshot;
      if (!room) return state;
      const players = applyPlayers(room.players, message.set, message.left);
      // "Wait for another player" is answered by one arriving.
      const notice = state.notice === 'need_players' && players.length > room.players.length ? null : state.notice;
      return { ...state, notice, snapshot: { ...room, players } };
    }
    case 'countdown': {
      const clockSamples = withSample(state.clockSamples, message.serverNow, receivedAt);
      if (!state.snapshot) return { ...state, clockSamples };
      // A cancelled countdown may come with the reason it stopped, so only a new one clears the notice.
      const notice = message.startsAtServer === null ? state.notice : null;
      return { ...state, clockSamples, notice, snapshot: { ...state.snapshot, startsAtServer: message.startsAtServer } };
    }
    case 'pong':
      return { ...state, clockSamples: withSample(state.clockSamples, message.serverNow, receivedAt) };
    case 'error': {
      const gone = GONE_BY_ERROR[message.code];
      return gone ? { ...state, gone } : { ...state, notice: message.code };
    }
    case 'closed':
      return { ...state, gone: GONE_BY_CLOSE[message.reason] };
    case 'kicked':
      return { ...state, gone: 'kicked' };
    default: // a message from a newer server
      return state;
  }
}

/** The wait before each reconnect attempt. The last one repeats until the room is gone or the player leaves. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 5000] as const;
/** After this many failed attempts the app says it is offline and shows Retry, and keeps trying. */
export const OFFLINE_AFTER = 3;
/** An attempt that has had no snapshot after this long has failed. Long enough for a very slow connection. */
export const JOIN_TIMEOUT_MS = 15_000;

/** The wait before reconnect attempt `n` (0-based). */
export function reconnectDelay(n: number): number {
  return RECONNECT_DELAYS_MS[Math.min(n, RECONNECT_DELAYS_MS.length - 1)];
}

/** A question's remaining time on the server's clock, never negative. */
export function remainingMs(snapshot: RoomSnapshot, serverNow: number): number {
  return snapshot.endsAtServer === null ? 0 : Math.max(0, snapshot.endsAtServer - serverNow);
}

/** Milliseconds until the lobby's countdown starts the game, never negative. Null when none is set. */
export function startsInMs(snapshot: RoomSnapshot, serverNow: number): number | null {
  return snapshot.phase !== 'lobby' || snapshot.startsAtServer == null ? null : Math.max(0, snapshot.startsAtServer - serverNow);
}

/** Your own row of the standings, if the snapshot has one. */
export function myStanding(snapshot: RoomSnapshot) {
  return snapshot.standings?.find((r) => r.id === snapshot.you) ?? null;
}

/** Marks for the progress dots: what you answered in each finished question. */
export function myMarks(snapshot: RoomSnapshot, shown: number): ('correct' | 'wrong' | 'timeout')[] {
  return Array.from({ length: shown }, (_, n) => {
    const a = snapshot.yours[n];
    return !a || a.pick === null ? 'timeout' : a.pick === 0 ? 'correct' : 'wrong';
  });
}
