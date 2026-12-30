import { request } from './client';
import type { LivePool, LiveRoomSettings, PoolChange, QuestionList, QuestionListParams } from './types';

const base = '/v1/admin/live-pools';

export const listPools = () => request<{ pools: LivePool[] }>('GET', base).then((r) => r.pools);
export const getPool = (id: number) => request<LivePool>('GET', `${base}/${id}`);
export const createPool = (name: string) => request<LivePool>('POST', base, { body: { name } });
export const renamePool = (id: number, name: string) => request<LivePool>('PATCH', `${base}/${id}`, { body: { name } });
export const deletePool = (id: number) => request<undefined>('DELETE', `${base}/${id}`);
export const setPoolActive = (id: number, active: boolean) => request<LivePool>('POST', `${base}/${id}/${active ? 'activate' : 'deactivate'}`);
/** Every question in the pool counts as unplayed again. Admins only. */
export const resetPool = (id: number) => request<LivePool>('POST', `${base}/${id}/reset`);

export const listPoolQuestions = (id: number, params: QuestionListParams) =>
  request<QuestionList>('GET', `${base}/${id}/questions`, {
    query: { ...params, page: params.page && params.page > 1 ? params.page : undefined },
  });

/** A dry run reports what would happen and changes nothing. */
export const addToPool = (id: number, ids: string[], dryRun = false) =>
  request<PoolChange>('POST', `${base}/${id}/questions`, { body: { ids, dryRun } });
export const removeFromPool = (id: number, ids: string[]) => request<PoolChange>('POST', `${base}/${id}/questions/remove`, { body: { ids } });

const settings = '/v1/admin/live-rooms/settings';
export const getRoomSettings = () => request<LiveRoomSettings>('GET', settings);
export const putRoomSettings = (s: Pick<LiveRoomSettings, 'creators' | 'maxPlayers' | 'questions'>) => request<LiveRoomSettings>('PUT', settings, { body: s });
