/** Whether the phone's connection is good enough to answer in time. Measured by pings in the lobby. */
export type Quality = 'good' | 'weak';

/** A ping goes out this often. One unanswered after `PING_LOST_MS` counts as lost. */
export const PING_EVERY_MS = 4000;
export const PING_LOST_MS = 3000;
/** A round trip slower than this is weak: the player sees each question late, and their answer arrives late. */
export const SLOW_TRIP_MS = 1000;
const KEPT = 3;

/** The last few round trips, with one more. A lost ping is `Infinity`. */
export function addTrip(trips: readonly number[], ms: number): number[] {
  return [...trips, ms].slice(-KEPT);
}

/** By the middle one, so a single slow ping doesn't flip the sign. Null before the first. */
export function qualityOf(trips: readonly number[]): Quality | null {
  if (trips.length === 0) return null;
  const middle = [...trips].sort((a, b) => a - b)[Math.floor(trips.length / 2)];
  return middle > SLOW_TRIP_MS ? 'weak' : 'good';
}
