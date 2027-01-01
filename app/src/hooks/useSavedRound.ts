import { useCallback, useEffect, useRef, useState } from 'react';

import { useGameActions } from '@/hooks/useGameActions';
import type { GameId } from '@/lib/games/common';
import type { DayKey } from '@/lib/clock';
import { useIsLive } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useLiveGames } from '@/store/useLiveGamesStore';

/** The result of an ended round, as `finishDaily` takes it. */
export interface RoundResult {
  points: number;
  solved: boolean;
  grid: string;
}

/**
 * Keeps a daily puzzle's round on this phone, so leaving or reloading resumes it instead of
 * dealing the same puzzle fresh. Returns the round saved when the screen opened, and how to
 * save it. Practice rounds are not kept.
 */
export function useSavedRound<T extends { result?: RoundResult }>(game: GameId, day: DayKey, daily: boolean) {
  const live = useIsLive();
  const key = `${live ? 'live' : 'demo'}:${game}`;
  const [saved] = useState(() => {
    const round = useGame.getState().gameRounds[key];
    return daily && round?.day === day ? (round.state as T) : undefined;
  });
  const save = useCallback(
    (state: T) => {
      if (daily) useGame.getState().saveRound(key, day, state);
    },
    [daily, key, day],
  );

  // Live: a result that never reached the server (no signal, say) is sent again on reopening.
  const { finishDaily } = useGameActions(game, day);
  const missing = useLiveGames((s) => s.loaded && s.day === day && !s.games[game]);
  const resent = useRef(false);
  useEffect(() => {
    if (!live || !missing || !saved?.result || resent.current) return;
    resent.current = true;
    finishDaily(day, saved.result);
  }, [live, missing, saved, finishDaily, day]);

  return [saved, save] as const;
}
