import { request } from './client';
import type { AdminDuelDetail, AdminDuelList, DuelStatus } from './types';

export interface DuelQuery {
  status?: DuelStatus;
  /** Matches either player's name or user id. */
  q?: string;
  page?: number;
}

export const listDuels = (query: DuelQuery) => request<AdminDuelList>('GET', '/v1/admin/duels', { query: { ...query } });

export const getDuel = (id: string) => request<AdminDuelDetail>('GET', `/v1/admin/duels/${encodeURIComponent(id)}`);

/** Admin only. Cancels the duel and takes back any coins it paid. A note is required. */
export const voidDuel = (id: string, note: string) => request<AdminDuelDetail>('POST', `/v1/admin/duels/${encodeURIComponent(id)}/void`, { body: { note } });
