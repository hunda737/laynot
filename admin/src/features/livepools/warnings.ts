import { useQuery } from '@tanstack/react-query';
import { getRoomSettings } from '@/api/livePools';
import type { Difficulty, LivePool } from '@/api/types';

/** What a server that hasn't answered yet is taken to use. */
const DEFAULT_PER_GAME = 7;

/** How many questions a room's game has now. */
export function usePerGame(): number {
  return useQuery({ queryKey: ['room-settings'], queryFn: getRoomSettings }).data?.questions ?? DEFAULT_PER_GAME;
}

/** How many of each level a game has: liveRamp in backend/internal/question/livepool.go. */
function perLevel(perGame: number): Record<Difficulty, number> {
  const side = Math.round(perGame * 0.3);
  return { easy: side, medium: perGame - 2 * side, hard: side };
}

/** What staff should know before an event plays this pool. Empty when it can fill a whole game. */
export function poolWarnings(pool: LivePool, perGame: number): string[] {
  if (pool.usable < perGame) return [`Fewer than ${perGame} usable questions: rooms fill up with general ones.`];
  const need = perLevel(perGame);
  const short = (Object.keys(need) as Difficulty[]).filter((l) => pool.levels[l] < need[l]);
  return short.map((l) => `Fewer than ${need[l]} ${l} questions: rooms use another level instead.`);
}
