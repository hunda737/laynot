import type { RoomClosedReason, RoomErrorCode, RoomSnapshot, ServerMessage } from '@/services/api/contracts';

/** How many recent clock samples are kept. */
const SAMPLES = 8;

/** Why a player can no longer be in the room. */
export type GoneReason = 'not_found' | 'full' | 'started' | 'kicked' | 'host_left' | 'admin' | 'expired' | 'replaced';

export interface RoomState {
  snapshot: RoomSnapshot | null;
  /** `serverNow - receivedAt` for the last few snapshots. */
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

/** Apply one server message. `receivedAt` is the phone's own clock when it arrived. */
export function reduceRoom(state: RoomState, message: ServerMessage, receivedAt: number): RoomState {
  switch (message.type) {
    case 'state':
      return {
        ...state,
        snapshot: message,
        clockSamples: [...state.clockSamples, message.serverNow - receivedAt].slice(-SAMPLES),
        notice: null,
      };
    case 'answered': {
      const room = state.snapshot;
      if (!room || room.phase !== 'question' || room.index !== message.index) return state;
      const ids = new Set(message.ids);
      return { ...state, snapshot: { ...room, players: room.players.map((p) => (ids.has(p.id) ? { ...p, answered: true } : p)) } };
    }
    case 'error': {
      const gone = GONE_BY_ERROR[message.code];
      return gone ? { ...state, gone } : { ...state, notice: message.code };
    }
    case 'closed':
      return { ...state, gone: GONE_BY_CLOSE[message.reason] };
    case 'kicked':
      return { ...state, gone: 'kicked' };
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
