import { request } from './client';
import type { AdminLeague, AdminLeagueDetail, AdminLeagueList, LeagueStatus } from './types';

export interface LeagueQuery {
  /** Matches the league name, or the owner's name or user id. */
  q?: string;
  status?: LeagueStatus;
  page?: number;
}

export const listLeagues = (query: LeagueQuery) => request<AdminLeagueList>('GET', '/v1/admin/leagues', { query: { ...query } });

export const getLeague = (id: string) => request<AdminLeagueDetail>('GET', `/v1/admin/leagues/${encodeURIComponent(id)}`);

/** Admin only. Takes a member out of the league and its board. They can rejoin with an invite. A note is required. */
export const removeLeagueMember = (id: string, userId: number, note: string) =>
  request<AdminLeagueDetail>('POST', `/v1/admin/leagues/${encodeURIComponent(id)}/members/${userId}/remove`, { body: { note } });

/** Admin only. Closes the league: nobody can join and it disappears from members' lists. A note is required. */
export const closeLeague = (id: string, note: string) => request<AdminLeague>('POST', `/v1/admin/leagues/${encodeURIComponent(id)}/close`, { body: { note } });
