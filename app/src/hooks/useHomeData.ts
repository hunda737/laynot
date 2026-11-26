import { useMemo } from 'react';

import { useCountUp } from '@/components/motion';
import { CATEGORIES, QUESTIONS, type CategoryId } from '@/data/questions';
import { STREET_EPISODES } from '@/data/street';
import { useDuels } from '@/hooks/useDuels';
import { useNow } from '@/hooks/useNow';
import { useOpenTopic } from '@/hooks/useOpenTopic';
import { dayKey } from '@/lib/clock';
import { effectiveStreak, streakAtRisk, weekStrip } from '@/lib/streak';
import { useGame } from '@/store/useGameStore';

export const QUESTION_COUNT = QUESTIONS.reduce<Partial<Record<CategoryId, number>>>((counts, q) => {
  counts[q.category] = (counts[q.category] ?? 0) + 1;
  return counts;
}, {});

/** Categories that have questions to play. */
export const PLAYABLE = CATEGORIES.filter((c) => (QUESTION_COUNT[c.id] ?? 0) > 0);

/** The newest Beat the Street episode. */
export const FEATURED = [...STREET_EPISODES].sort((a, b) => b.posted.localeCompare(a.posted))[0];

/** Everything the Home tab shows, whatever design draws it. */
export function useHomeData() {
  const now = useNow();
  const today = dayKey(now);

  const profile = useGame((s) => s.profile);
  const streak = useGame((s) => s.streak);
  const history = useGame((s) => s.dailyHistory);
  const progress = useGame((s) => s.dailyProgress);
  const topicStats = useGame((s) => s.topicStats);
  const streetResults = useGame((s) => s.streetResults);
  const games = useGame((s) => s.gameResults);
  const gamesPoints = useGame((s) => s.gamesPoints);

  const record = history[today];
  const points = useMemo(() => Object.values(history).reduce((sum, r) => sum + r.score, 0) + gamesPoints, [history, gamesPoints]);
  const shownPoints = useCountUp(points);
  // A day with only a Games puzzle played still counts as played on the strip.
  const days = useMemo(() => weekStrip({ ...games, ...history }, streak, today), [games, history, streak, today]);
  const atRisk = streakAtRisk(streak, today) && !record;
  // An at-risk streak still counts until today ends, so show the days it would keep.
  const streakShown = atRisk ? streak.current : effectiveStreak(streak, today);
  const answered = progress?.day === today ? progress.answers.length : 0;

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
    streetResults,
    games,
    yourTurn,
    topic,
  };
}
