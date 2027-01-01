import { useCallback, useEffect, useRef, useState } from 'react';

import { useGameActions } from '@/hooks/useGameActions';
import type { GameKind } from '@/hooks/useOpenGame';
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

/** Live: the server's practice session, which holds the staked life until the result is sent. */
type Session = { id: number; game: string };

/** What is stored with a practice round, beside the screen's own state. */
export interface SavedPractice {
  /** The game the puzzle is from: Wordle has one per language. */
  game: GameId;
  over: boolean;
  session: Session | null;
}

/** One practice round is kept per game on the Games tab, as one life is staked at a time. */
export const practiceKey = (live: boolean, kind: GameKind) => `${live ? 'live' : 'demo'}:practice:${kind}`;

/**
 * Keeps a puzzle's round on this phone, so leaving or reloading resumes it instead of dealing a
 * fresh one. Returns the round saved when the screen opened, how to save it, and how to drop it
 * when the player gives up a practice round.
 *
 * A daily round is kept for its day. A practice round is kept until `useOpenGame` stakes the next
 * one, whatever the day, as its life is already paid.
 */
export function useSavedRound<T extends { status?: string; phase?: string; result?: RoundResult }>(
  game: GameId,
  day: DayKey,
  daily: boolean,
) {
  const live = useIsLive();
  const kind = (game.startsWith('wordle') ? 'wordle' : game) as GameKind;
  const key = daily ? `${live ? 'live' : 'demo'}:${game}` : practiceKey(live, kind);
  const [opened] = useState(() => {
    const round = useGame.getState().gameRounds[key];
    if (daily) return { saved: round?.day === day ? (round.state as T) : undefined, session: null };
    const practice = round?.state as (T & SavedPractice) | undefined;
    const staked = useLiveGames.getState().practice;
    return {
      saved: practice?.game === game ? (practice as T) : undefined,
      // Switching the Wordle language keeps the same stake.
      session: practice?.session ?? (live && staked?.game.startsWith(kind) ? staked : null),
      over: practice?.over,
    };
  });
  const { saved, session, over } = opened;

  // The session is only in memory, so a resumed practice round hands it back to be closed at the end.
  useEffect(() => {
    if (live && session && !over) useLiveGames.getState().setPractice(session);
  }, [live, session, over]);

  const save = useCallback(
    (state: T) => {
      const done = (state.status ?? state.phase) === 'done';
      useGame.getState().saveRound(key, day, daily ? state : { ...state, game, session, over: done });
    },
    [daily, key, day, game, session],
  );
  const discard = useCallback(() => useGame.getState().clearRound(key), [key]);

  // Live: a daily result that never reached the server (no signal, say) is sent again on reopening.
  const { finishDaily } = useGameActions(game, day);
  const missing = useLiveGames((s) => s.loaded && s.day === day && !s.games[game]);
  const resent = useRef(false);
  useEffect(() => {
    if (!daily || !live || !missing || !saved?.result || resent.current) return;
    resent.current = true;
    finishDaily(day, saved.result);
  }, [daily, live, missing, saved, finishDaily, day]);

  return [saved, save, discard] as const;
}
