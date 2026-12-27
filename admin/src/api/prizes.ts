import { request } from './client';
import type { AssignWeekBody, Prize, PrizeWeek, PrizeWeekSummary } from './types';

const week = (w: string) => `/v1/admin/prizes/weeks/${w}`;

/** Settled weeks, hand-assigned weeks, and finished weeks nobody has settled yet. Newest first. */
export const listPrizeWeeks = () => request<{ weeks: PrizeWeekSummary[] }>('GET', '/v1/admin/prizes/weeks');

/** `weekStart` is any day of the week. Payout numbers come back for admins only. */
export const getPrizeWeek = (weekStart: string) => request<PrizeWeek>('GET', week(weekStart));

/** Admin only. Settling a settled week changes nothing. */
export const settleWeek = (weekStart: string) => request<PrizeWeek>('POST', `${week(weekStart)}/settle`);

/** Admin only. Refused once any prize in the week is paid. */
export const resettleWeek = (weekStart: string) => request<PrizeWeek>('POST', `${week(weekStart)}/resettle`);

/** Admin only, before the week settles. Replaces the earlier assignment. */
export const assignWeek = (weekStart: string, body: AssignWeekBody) => request<PrizeWeek>('PUT', week(weekStart), { body });

/** Admin only. The winner must have given a number first. */
export const markPaid = (prizeId: number, note: string) => request<Prize>('POST', `/v1/admin/prizes/${prizeId}/paid`, { body: { note } });
