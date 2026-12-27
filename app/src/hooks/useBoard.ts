import { useMemo } from 'react';

import { toBoardEntries } from '@/lib/liveDaily';
import { useIsLive } from '@/services/api';
import { fetchDailyBoard, fetchWeeklyBoard } from '@/services/api/core';
import { useApiData } from './useApiData';

import { useT } from '@/i18n';
import { dayKey } from '@/lib/clock';
import type { Bot } from '@/data/players';
import { dayScores } from '@/lib/games/common';
import { buildBoard, type BoardEntry, type Period, type YouInput } from '@/lib/leaderboard';
import { useProfile } from './useProfile';
import { useGame } from '@/store/useGameStore';
import { useNow } from './useNow';

/** The player as the leaderboard sees them: each day is the Daily Challenge plus the capped games points. */
export function useYouInput(): YouInput {
  const { t } = useT();
  const profile = useProfile();
  const history = useGame((s) => s.dailyHistory);
  const games = useGame((s) => s.gameResults);
  return useMemo(
    () => ({
      name: profile?.name ?? t('ranks.you'),
      city: '',
      scores: dayScores(history, games),
    }),
    [profile, history, games, t],
  );
}

const NO_ENTRIES: BoardEntry[] = [];

/** A live board for the given players. Pass a stable (memoized) member list. */
export function useBoard(members: readonly Bot[], period: Period) {
  const now = useNow(60_000);
  const today = dayKey(now);
  const hour = new Date(now).getHours();
  const you = useYouInput();
  const demoBoard = useMemo(() => buildBoard({ members, period, today, hour, you }), [members, period, today, hour, you]);

  // Live: the server's own board (the same players for everyone), reloaded each minute.
  const live = useIsLive();
  const server = useApiData(
    `global:${period}`,
    async () => {
      const b = period === 'today' ? await fetchDailyBoard() : await fetchWeeklyBoard();
      return toBoardEntries(b.top, b.me, you.name);
    },
    { enabled: live, tick: Math.floor(now / 60_000) },
  );
  const board = live ? (server.data ?? NO_ENTRIES) : demoBoard;
  return { board, today, now, you, loading: live && server.loading };
}
