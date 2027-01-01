import { SPONSORED_QUESTIONS } from '@/data/sponsors';
import { STREET_QUESTIONS } from '@/data/street';
import { ApiError, type ReportReason } from '@/services/api/contracts';

/** In the order they are offered. */
export const REPORT_REASONS: ReportReason[] = ['wrong_answer', 'typo', 'unclear', 'offensive', 'other'];

/** The server refuses a longer note. */
export const NOTE_MAX = 500;

/** Street and sponsored questions live only in the app, so the server has nothing to attach a report to. */
const APP_ONLY = new Set([...STREET_QUESTIONS, ...SPONSORED_QUESTIONS].map((q) => q.id));

export const reportable = (questionId: string): boolean => !APP_ONLY.has(questionId);

/** What a failed report means: it is already in, the server has no such question, or it is worth another try. */
export function reportOutcome(error: unknown): 'done' | 'gone' | 'failed' {
  if (error instanceof ApiError && error.code === 'already_reported') return 'done';
  if (error instanceof ApiError && error.status === 404) return 'gone';
  return 'failed';
}
