import type { Difficulty, LivePool } from '@/api/types';

/** A room's game: 7 questions, 2 easy, 3 medium and 2 hard. */
export const PER_GAME = 7;
const PER_LEVEL: Record<Difficulty, number> = { easy: 2, medium: 3, hard: 2 };

/** What staff should know before an event plays this pool. Empty when it can fill a whole game. */
export function poolWarnings(pool: LivePool): string[] {
  if (pool.usable < PER_GAME) return [`Fewer than ${PER_GAME} usable questions: rooms fill up with general ones.`];
  const short = (Object.keys(PER_LEVEL) as Difficulty[]).filter((l) => pool.levels[l] < PER_LEVEL[l]);
  return short.map((l) => `Fewer than ${PER_LEVEL[l]} ${l} questions: rooms use another level instead.`);
}
