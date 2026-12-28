import { ApiError } from '@/lib/errors';
import { RawBody, request } from './client';
import type {
  BulkAction,
  BulkResult,
  Content,
  ContentPatch,
  ImportReport,
  Question,
  QuestionDetail,
  QuestionList,
  QuestionListParams,
  SavedQuestion,
  WorkflowAction,
} from './types';

export const listQuestions = (params: QuestionListParams, signal?: AbortSignal) =>
  request<QuestionList>('GET', '/v1/admin/questions', {
    query: { ...params, page: params.page && params.page > 1 ? params.page : undefined },
    signal,
  });

export const getQuestion = (id: string) =>
  request<QuestionDetail>('GET', `/v1/admin/questions/${encodeURIComponent(id)}`);

/** The server stores an instant; the editor picks a date, and the question is served through the end of it. */
const endOfDay = (date: string) => `${date}T23:59:59Z`;

/** With a live pool, the question belongs to it from the start and no other game ever has it. */
export const createQuestion = (content: Content, livePool?: number) =>
  request<Question>('POST', '/v1/admin/questions', {
    body: { ...content, expiresAt: content.expiresAt ? endOfDay(content.expiresAt) : null, livePool },
  });

function isReport(data: unknown): data is ImportReport {
  return typeof data === 'object' && data !== null && Array.isArray((data as ImportReport).errors);
}

/**
 * Check (dryRun) or import a CSV. A file with problems is a normal answer, not a failure: the server
 * replies 422 with the same report a dry run gives, and nothing is created.
 */
export async function importQuestions(csv: string, dryRun: boolean, livePool?: number): Promise<ImportReport> {
  try {
    return await request<ImportReport>('POST', '/v1/admin/questions/import', {
      body: new RawBody(csv, 'text/csv'),
      query: { dryRun: dryRun ? 'true' : undefined, livePool },
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 422 && isReport(err.details)) return err.details;
    throw err;
  }
}

const PATCHABLE = ['category', 'difficulty', 'text', 'choices', 'fact', 'daily', 'tags', 'groupId', 'levelLocked'] as const;

/**
 * Send only the changed fields plus the version the editor loaded. The server rejects unknown
 * keys, and a missing version skips its conflict check, so both are handled here.
 */
export const updateQuestion = (id: string, patch: ContentPatch, version: number) => {
  const body: Record<string, unknown> = { version };
  for (const key of PATCHABLE) {
    if (patch[key] !== undefined) body[key] = patch[key];
  }
  // null can't be told apart from "unchanged" in the server's patch, so removing the expiry is its own flag.
  if (patch.expiresAt === null) body.clearExpiry = true;
  else if (patch.expiresAt !== undefined) body.expiresAt = endOfDay(patch.expiresAt);
  return request<SavedQuestion>('PATCH', `/v1/admin/questions/${encodeURIComponent(id)}`, { body });
};

export const transitionQuestion = (id: string, action: WorkflowAction, note?: string) =>
  request<Question>('POST', `/v1/admin/questions/${encodeURIComponent(id)}/${action}`, {
    body: note?.trim() ? { note: note.trim() } : undefined,
  });

/** Questions that can't be changed come back in `failed`; the rest are saved. */
export const bulkQuestions = (ids: string[], action: BulkAction, note?: string) =>
  request<BulkResult>('POST', '/v1/admin/questions/bulk', { body: { ids, action, note: note?.trim() || undefined } });
