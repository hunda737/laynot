import type { EventStatus, RoomPlayerView, RoomStandingRow } from '@/services/api/contracts';

/** Players a lobby shows. A room can hold 200, and drawing them all pushes everything else off a phone. */
export const LOBBY_SHOWN = 24;
/** Rows of the final ranking that are shown, besides your own. */
export const TOP_SHOWN = 10;

/** You and the host first, then the others in the order they joined. `hidden` is how many are left out. */
export function lobbyPlayers(players: readonly RoomPlayerView[], you: string, limit = LOBBY_SHOWN): { shown: RoomPlayerView[]; hidden: number } {
  const first = players.filter((p) => p.id === you || p.host);
  const others = players.filter((p) => p.id !== you && !p.host);
  first.sort((a, b) => Number(b.id === you) - Number(a.id === you));
  const shown = [...first, ...others].slice(0, limit);
  return { shown, hidden: players.length - shown.length };
}

/** The top of the ranking, and your own row when it isn't in there. */
export function topRows(rows: readonly RoomStandingRow[], you: string, limit = TOP_SHOWN): { top: RoomStandingRow[]; mine: RoomStandingRow | null } {
  const top = rows.slice(0, limit);
  return { top, mine: top.some((r) => r.id === you) ? null : (rows.find((r) => r.id === you) ?? null) };
}

/** What to offer someone who has no game now. */
export type NextStep =
  /** No event is on, or it isn't known yet. */
  | { kind: 'none' }
  | { kind: 'join'; code: string }
  /** `opening`: no room yet. `full`: the lobby has no space. `playing`: a game is on. */
  | { kind: 'wait'; why: 'opening' | 'full' | 'playing' };

/** `always`: they came by the event link, so they wait even when no event is on yet. */
export function nextStep(event: EventStatus | null, always = false): NextStep {
  if (!event) return always ? { kind: 'wait', why: 'opening' } : { kind: 'none' };
  if (event.on && event.room && event.canJoin) return { kind: 'join', code: event.room.code };
  if (!event.on && !always) return { kind: 'none' };
  const phase = event.on ? event.room?.phase : undefined;
  return { kind: 'wait', why: phase === undefined || phase === 'final' ? 'opening' : phase === 'lobby' ? 'full' : 'playing' };
}

/** How often someone waiting asks, and someone who may never need to. A random part spreads a crowd out. */
export function askAgainMs(eager: boolean, random = Math.random()): number {
  return Math.round((eager ? 2500 : 10_000) + random * 1000);
}

/**
 * The room to go into without asking, or null. Only for someone who has been waiting: a player who finds a room
 * open right away gets a button. `held` keeps them on a result they have only just been shown.
 */
export function roomToEnter(step: NextStep, waited: boolean, held: boolean): string | null {
  return step.kind === 'join' && waited && !held ? step.code : null;
}
