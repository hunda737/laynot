import { request } from './client';
import type { WeekBoard } from './types';

/** `week` is any day of the wanted Monday-to-Sunday week; leave it out for this week. */
export const getWeeklyBoard = (week?: string) => request<WeekBoard>('GET', '/v1/weekly/leaderboard', { query: { week } });
