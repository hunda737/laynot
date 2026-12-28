import { request } from './client';
import type { Category, Session, User } from './types';

export const requestOtp = (phone: string) =>
  request<undefined>('POST', '/v1/auth/otp/request', { body: { phone }, auth: false });

export const verifyOtp = (phone: string, code: string) =>
  request<Session>('POST', '/v1/auth/otp/verify', { body: { phone, code }, auth: false });

export const loginPassword = (username: string, password: string) =>
  request<Session>('POST', '/v1/auth/password', { body: { username, password }, auth: false });

/** Ends every session of the account. The answer is a new one for this browser. */
export const setOwnPassword = (body: { username?: string; currentPassword?: string; newPassword: string }) =>
  request<Session>('PUT', '/v1/me/password', { body });

export const logout = (refreshToken: string) =>
  request<undefined>('POST', '/v1/auth/logout', { body: { refreshToken }, auth: false });

export const me = () => request<User>('GET', '/v1/me');

export const categories = () =>
  request<{ categories: Category[] }>('GET', '/v1/categories', { query: { pictures: '1' } }).then((r) => r.categories);
