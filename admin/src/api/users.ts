import { request } from './client';
import type { Role, User, UserList } from './types';

export const listUsers = (params: { q?: string; page?: number }) =>
  request<UserList>('GET', '/v1/admin/users', {
    query: { q: params.q, page: params.page && params.page > 1 ? params.page : undefined },
  });

export const updateUser = (id: number, patch: { role?: Role; status?: 'active' | 'banned' }) =>
  request<User>('PATCH', `/v1/admin/users/${id}`, { body: patch });

/** Editors and admins only. Signs them out everywhere. */
export const setUserLogin = (id: number, username: string, password: string) =>
  request<User>('PUT', `/v1/admin/users/${id}/login`, { body: { username, password } });

export const removeUserLogin = (id: number) => request<User>('DELETE', `/v1/admin/users/${id}/login`);
