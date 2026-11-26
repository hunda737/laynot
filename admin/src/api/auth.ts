import { request } from './client';
import type { Category, Session, User } from './types';

export const requestOtp = (phone: string) =>
  request<undefined>('POST', '/v1/auth/otp/request', { body: { phone }, auth: false });

export const verifyOtp = (phone: string, code: string) =>
  request<Session>('POST', '/v1/auth/otp/verify', { body: { phone, code }, auth: false });

export const logout = (refreshToken: string) =>
  request<undefined>('POST', '/v1/auth/logout', { body: { refreshToken }, auth: false });

export const me = () => request<User>('GET', '/v1/me');

export const categories = () =>
  request<{ categories: Category[] }>('GET', '/v1/categories').then((r) => r.categories);
