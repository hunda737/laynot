import { useMemo } from 'react';

import type { CategoryId } from '@/data/questions';
import { useIsLive } from '@/services/api';
import { fetchTopics } from '@/services/api/core';
import { useGame, type TopicStat } from '@/store/useGameStore';
import { useApiData } from './useApiData';

const NONE: Partial<Record<CategoryId, TopicStat>> = {};

/**
 * Per-category progress. Demo: kept on this phone. Live: the server's numbers (it counts
 * answers, not rounds, so rounds are the answers in tens), plus which categories can be
 * played right now. `playable` is null until known, and always null in Demo (no filter).
 */
export function useTopicStats(): { stats: Partial<Record<CategoryId, TopicStat>>; playable: ReadonlySet<string> | null } {
  const live = useIsLive();
  const local = useGame((s) => s.topicStats);
  const server = useApiData('topics', fetchTopics, { enabled: live });
  return useMemo(() => {
    if (!live) return { stats: local, playable: null };
    if (!server.data) return { stats: NONE, playable: null };
    const stats: Partial<Record<CategoryId, TopicStat>> = {};
    for (const t of server.data) {
      if (t.answered === 0) continue;
      stats[t.id as CategoryId] = {
        rounds: Math.ceil(t.answered / 10),
        answered: t.answered,
        correct: Math.round(t.answered * t.accuracy),
        best: t.bestStreak,
      };
    }
    return { stats, playable: new Set(server.data.filter((t) => t.playable).map((t) => t.id)) };
  }, [live, local, server.data]);
}
