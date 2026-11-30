import { request } from './client';
import type { CandidateList, DailySettings, DayView, ScheduleDay } from './types';

const day = (d: string) => `/v1/admin/daily/${d}`;

/** Every day from `from` for a week unless `to` is given, including the ones nobody has picked for. */
export const getSchedule = (from?: string, to?: string) =>
  request<{ days: ScheduleDay[] }>('GET', '/v1/admin/daily', { query: { from, to } });

export const getDay = (d: string) => request<DayView>('GET', day(d));

/**
 * Set a day's questions by hand, in order: none up to the day's target. It goes back to draft until it is
 * approved, and an empty list clears the day.
 */
export const replaceDay = (d: string, questionIds: string[]) =>
  request<DayView>('PUT', day(d), { body: { questionIds } });

/** The review that makes a day playable. It needs a full day. */
export const approveDay = (d: string) => request<DayView>('POST', `${day(d)}/approve`);

/** Opt-in: fill the empty places of one day, keeping what is picked. The result is a draft to review. */
export const autofillDay = (d: string) => request<DayView>('POST', `${day(d)}/autofill`);

/** Opt-in: the same for every open day in the range (this week by default). Approved and played days are left alone. */
export const autofillWeek = (from?: string, to?: string) =>
  request<{ days: ScheduleDay[] }>('POST', '/v1/admin/daily/autofill', { body: from || to ? { from, to } : undefined });

/** The daily reserve that could go in a day: never-used and longest-unused first. */
export const getCandidates = (d: string, params: { level?: string; category?: string; q?: string; page?: number } = {}) =>
  request<CandidateList>('GET', `${day(d)}/candidates`, { query: { ...params, page: params.page && params.page > 1 ? params.page : undefined } });

export const getSettings = () => request<DailySettings>('GET', '/v1/admin/settings');

/** Admins only. Applies to days not approved yet; an approved day keeps its size. */
export const updateSettings = (dailyCount: number) => request<DailySettings>('PUT', '/v1/admin/settings', { body: { dailyCount } });
