import { create } from 'zustand';

import type { Question } from '@/data/bank/builder';
import type { DailyState, DailySummary } from '@/services/api/contracts';
import { fetchDaily } from '@/services/api/core';
import type { AnswerLog, DailyRecord } from './useGameStore';

/**
 * Live mode's view of the Daily Challenge. Not saved: the server keeps the attempt, and this
 * only holds what the screens need between a finished round and the result page.
 */
export interface LiveResult {
  record: DailyRecord;
  /** Questions answered in this session, in the stored shape (right answer first), for the review list. Empty after a restart. */
  questions: Record<string, Question>;
}

interface LiveDailyState {
  /** Today's state from the server, or null until read. */
  today: DailyState | null;
  result: LiveResult | null;
  /** False when the server could not be read. */
  refresh: () => Promise<boolean>;
  finish: (summary: DailySummary, logs: AnswerLog[], questions: Record<string, Question>) => void;
  clear: () => void;
}

/** A record the result screen can show. Coins and streak are not part of the server's Daily, so they stay zero. */
export function recordFrom(summary: Pick<DailySummary, 'day' | 'score' | 'correct' | 'total' | 'answers'>, logs: AnswerLog[]): DailyRecord {
  const answers: AnswerLog[] = summary.answers.map((a, i) => logs[i] ?? { questionId: `daily-${a.idx}`, pick: null, mark: a.mark, points: a.points });
  return { day: summary.day, score: summary.score, correct: summary.correct, total: summary.total, answers, coins: 0, streakAfter: 0 };
}

export const useLiveDaily = create<LiveDailyState>()((set) => ({
  today: null,
  result: null,
  refresh: async () => {
    try {
      const today = await fetchDaily();
      set((s) => ({
        today,
        // A finished day read fresh (after a restart) has no questions to review, only the marks.
        result:
          today.status === 'finished' && s.result?.record.day !== today.day
            ? { record: recordFrom({ ...today, total: today.total }, []), questions: {} }
            : s.result,
      }));
      return true;
    } catch {
      // Keep what we have.
      return false;
    }
  },
  finish: (summary, logs, questions) => {
    set((s) => ({
      result: { record: recordFrom(summary, logs), questions },
      today: s.today ? { ...s.today, status: 'finished', score: summary.score, correct: summary.correct } : s.today,
    }));
  },
  clear: () => set({ today: null, result: null }),
}));
