import { useCallback } from 'react';

import { PRACTICE_REWARD, DAILY_SOLVE_COINS, type DayGames, type GameId, type GameRecord } from '@/lib/games/common';
import { useIsLive, isLive } from '@/services/api';
import { endPractice, newRequestId, postGameResult, spendInGame, startPractice } from '@/services/api/core';
import { useGame } from '@/store/useGameStore';
import { useLiveDaily } from '@/store/useLiveDailyStore';
import { useLiveGames } from '@/store/useLiveGamesStore';
import { applyWallet, useWallet } from '@/store/useWalletStore';
import type { DayKey } from '@/lib/clock';

/** What a mini-game screen needs from the game's money and results, in Demo or Live. */
export interface GameActions {
  /** Today's finished result for this game, if any. */
  stored: GameRecord | undefined;
  /** Buy something in the game. False when the player can't afford it. */
  spend: (kind: string, cost: number) => boolean;
  /** Record the daily puzzle. The first result of the day counts; a second call returns it unchanged. */
  finishDaily: (day: DayKey, result: { points: number; solved: boolean; grid: string }) => GameRecord;
  /** End a practice puzzle. Returns the coins a win pays. */
  finishPractice: (won: boolean) => number;
}

/**
 * Demo: the persisted game store does all of it on this phone. Live: the server owns the coins
 * and results. The calls answer at once (the screen can't wait on a network), then the server's
 * numbers replace the guess when they arrive, so the wallet shown is always the server's.
 */
export function useGameActions(game: GameId, day: DayKey): GameActions {
  const live = useIsLive();
  const demoStored = useGame((s) => s.gameResults[day]?.[game]);
  const liveStored = useLiveGames((s) => s.games[game]);
  const spendCoins = useGame((s) => s.spendCoins);
  const finishGameDaily = useGame((s) => s.finishGameDaily);
  const finishGamePractice = useGame((s) => s.finishGamePractice);

  const spend = useCallback(
    (kind: string, cost: number) => {
      if (!isLive()) return spendCoins(cost);
      const wallet = useWallet.getState();
      if (wallet.coins < cost) return false;
      // Show the price paid right away; the server's wallet corrects it below.
      useWallet.setState({ coins: wallet.coins - cost });
      spendInGame(game, kind)
        .then((r) => applyWallet(r.wallet))
        .catch(() => void useWallet.getState().refresh());
      return true;
    },
    [game, spendCoins],
  );

  const finishDaily = useCallback<GameActions['finishDaily']>(
    (d, result) => {
      if (!isLive()) return finishGameDaily(game, d, result);
      const games = useLiveGames.getState();
      const existing = games.games[game];
      if (existing) return existing;
      const record: GameRecord = { ...result, coins: result.solved ? DAILY_SOLVE_COINS : 0, streakAfter: 0 };
      useLiveGames.getState().setRecord(games.day || d, game, record);
      postGameResult(game, result.points, result.solved, newRequestId())
        // A mini-game can start or extend the streak, which comes with the Daily's state.
        .then(() => Promise.all([useLiveGames.getState().refresh(), useLiveDaily.getState().refresh()]))
        .catch(() => void useLiveGames.getState().refresh());
      return record;
    },
    [game, finishGameDaily],
  );

  const finishPractice = useCallback(
    (won: boolean) => {
      if (!isLive()) return finishGamePractice(won);
      const practice = useLiveGames.getState().practice;
      useLiveGames.getState().setPractice(null);
      if (practice) {
        endPractice(practice.game, practice.id, won)
          .then((r) => applyWallet(r.wallet))
          .catch(() => void useWallet.getState().refresh());
      }
      return won ? PRACTICE_REWARD : 0;
    },
    [finishGamePractice],
  );

  return { stored: live ? liveStored : demoStored, spend, finishDaily, finishPractice };
}

/** Today's results for the Games tab and the Home strip. */
export function useTodayGames(today: DayKey): DayGames | undefined {
  const live = useIsLive();
  const demo = useGame((s) => s.gameResults[today]);
  const server = useLiveGames((s) => s.games);
  return live ? server : demo;
}

/** The stake for a practice puzzle on the server. Throws `ApiError` (`no_lives`) when out of lives. */
export async function stakePractice(game: string): Promise<void> {
  const r = await startPractice(game);
  applyWallet(r.wallet);
  useLiveGames.getState().setPractice({ id: r.practiceId, game });
}
