import { request } from './client';
import type {
  Content,
  ContentPatch,
  Question,
  QuestionDetail,
  QuestionList,
  QuestionListParams,
  WorkflowAction,
} from './types';

export const listQuestions = (params: QuestionListParams, signal?: AbortSignal) =>
  request<QuestionList>('GET', '/v1/admin/questions', {
    query: { ...params, page: params.page && params.page > 1 ? params.page : undefined },
    signal,
  });

export const getQuestion = (id: string) =>
  request<QuestionDetail>('GET', `/v1/admin/questions/${encodeURIComponent(id)}`);

export const createQuestion = (content: Content) =>
  request<Question>('POST', '/v1/admin/questions', { body: content });

const PATCHABLE = ['category', 'difficulty', 'text', 'choices', 'fact', 'daily'] as const;

/**
 * Send only the changed fields plus the version the editor loaded. The server rejects unknown
 * keys, and a missing version skips its conflict check, so both are handled here.
 */
export const updateQuestion = (id: string, patch: ContentPatch, version: number) => {
  const body: Record<string, unknown> = { version };
  for (const key of PATCHABLE) {
    if (patch[key] !== undefined) body[key] = patch[key];
  }
  return request<Question>('PATCH', `/v1/admin/questions/${encodeURIComponent(id)}`, { body });
};

export const transitionQuestion = (id: string, action: WorkflowAction, note?: string) =>
  request<Question>('POST', `/v1/admin/questions/${encodeURIComponent(id)}/${action}`, {
    body: note?.trim() ? { note: note.trim() } : undefined,
  });
