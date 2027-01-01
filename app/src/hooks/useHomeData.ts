import { useEffect, useMemo } from 'react';

import { useCountUp } from '@/components/motion';
import { STREET_EPISODES } from '@/data/street';
import { useBoard } from '@/hooks/useBoard';
import { useDuels } from '@/hooks/useDuels';
import { useNow } from '@/hooks/useNow';
import { useOpenTopic } from '@/hooks/useOpenTopic';
import { useTopicStats } from '@/hooks/useTopicStats';
import { dayKey } from '@/lib/clock';
import { effectiveStreak, EMPTY_STREAK, streakAtRisk, weekStrip } from '@/lib/streak';
import { useIsLive } from '@/services/api';
import { useProfile } from './useProfile';
import { useGame } from '@/store/useGameStore';
import { useLiveDaily } from '@/store/useLiveDailyStore';
import { useLiveGames } from '@/store/useLiveGamesStore';
import { useSession } from '@/store/useSessionStore';

/** The newest Beat the Street episode. */
export const FEATURED = [...STREET_EPISODES].sort((a, b) => b.posted.localeCompare(a.posted))[0];

/** Everything the Home tab shows, whatever design draws it. */
export function useHomeData() {
  const now = useNow();
  const today = dayKey(now);

  const profile = useProfile();
  const streak = useGame((s) => s.streak);
  const history = useGame((s) => s.dailyHistory);
  const progress = useGame((s) => s.dailyProgress);
  const { stats: topicStats, playable } = useTopicStats();
  const streetResults = useGame((s) => s.streetResults);
  const localGames = useGame((s) => s.gameResults);
  const serverGames = useLiveGames((s) => s.games);
  const gamesPoints = useGame((s) => s.gamesPoints);

  // Live: today's attempt and the points come from the server. Demo: from this phone.
  const live = useIsLive();
  const signedIn = useSession((s) => s.status === 'ready');
  const liveToday = useLiveDaily((s) => s.today);
  // The server decides what "today" is (its own time zone), so match its day, not the phone's.
  const liveDay = liveToday?.day ?? today;
  const liveRecord = useLiveDaily((s) => (s.result?.record.day === liveDay ? s.result.record : undefined));
  const refreshLive = useLiveDaily((s) => s.refresh);
  useEffect(() => {
    if (live && signedIn) void refreshLive();
  }, [live, signedIn, today, refreshLive]);
  const weekly = useBoard([], 'week');

  const games = useMemo(() => (live ? { [today]: serverGames } : localGames), [live, today, serverGames, localGames]);
  const record = live ? liveRecord : history[today];
  const demoPoints = useMemo(() => Object.values(history).reduce((sum, r) => sum + r.score, 0) + gamesPoints, [history, gamesPoints]);
  const points = live ? (weekly.board.find((e) => e.isYou)?.score ?? 0) : demoPoints;
  const shownPoints = useCountUp(points);
  // A day with only a Games puzzle played still counts as played on the strip.
  // Live: the server counts the streak.
  const liveStreak = liveToday?.streak;
  const shownStreak = live ? (liveStreak ?? EMPTY_STREAK) : streak;
  const days = useMemo(() => {
    const served = Object.fromEntries((liveStreak?.days ?? []).map((d) => [d, true]));
    return weekStrip(live ? { ...served, ...(record ? { [today]: record } : {}) } : { ...games, ...history }, shownStreak, today);
  }, [live, liveStreak, record, games, history, shownStreak, today]);
  const atRisk = streakAtRisk(shownStreak, today) && !record;
  // An at-risk streak still counts until today ends, so show the days it would keep.
  const streakShown = atRisk ? shownStreak.current : effectiveStreak(shownStreak, today);
  const answered = live ? (liveToday?.day === liveDay && liveToday.status === 'in_progress' ? liveToday.answers.length : 0) : progress?.day === today ? progress.answers.length : 0;

  const { yourTurn } = useDuels(30_000);
  const topic = useOpenTopic();

  return {
    now,
    today,
    profile,
    record,
    points,
    shownPoints,
    days,
    atRisk,
    streakShown,
    answered,
    topicStats,
    playableCategories: playable,
    streetResults,
    games,
    yourTurn,
    topic,
  };
}
