import { useMemo } from 'react';

import { BUILT_IN, type Category } from '@/lib/categories';
import { useIsLive } from '@/services/api';
import { fetchTopics } from '@/services/api/core';
import { useGame, type TopicStat } from '@/store/useGameStore';
import { useApiData } from './useApiData';
import { useCategories } from './useCategories';

type Stats = Partial<Record<string, TopicStat>>;
const NONE: Stats = {};

/**
 * Per-category progress, and the categories that can be played right now, in the order to show them.
 * Demo: progress is kept on this phone and every category can be played. Live: both come from the server (it
 * counts answers, not rounds, so rounds are the answers in tens). A signed-out player in Live plays the
 * built-in questions, so gets only the categories that have some.
 */
export function useTopicStats(): { stats: Stats; playable: readonly Category[] } {
  const live = useIsLive();
  const local = useGame((s) => s.topicStats);
  const categories = useCategories();
  const server = useApiData('topics', fetchTopics, { enabled: live });
  return useMemo(() => {
    if (!live) return { stats: local, playable: categories.filter((c) => BUILT_IN.some((b) => b.id === c.id)) };
    if (!server.data) return { stats: NONE, playable: categories.filter((c) => c.playable) };
    const stats: Stats = {};
    for (const t of server.data) {
      if (t.answered === 0) continue;
      stats[t.id] = {
        rounds: Math.ceil(t.answered / 10),
        answered: t.answered,
        correct: Math.round(t.answered * t.accuracy),
        best: t.bestStreak,
      };
    }
    const open = new Set(server.data.filter((t) => t.playable).map((t) => t.id));
    return { stats, playable: categories.filter((c) => open.has(c.id)) };
  }, [live, local, categories, server.data]);
}
