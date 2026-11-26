import { request } from './client';
import type { Role, User, UserList } from './types';

export const listUsers = (params: { q?: string; page?: number }) =>
  request<UserList>('GET', '/v1/admin/users', {
    query: { q: params.q, page: params.page && params.page > 1 ? params.page : undefined },
  });

export const updateUser = (id: number, patch: { role?: Role; status?: 'active' | 'banned' }) =>
  request<User>('PATCH', `/v1/admin/users/${id}`, { body: patch });
