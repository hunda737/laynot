import { request } from './client';
import type { DailyPreview } from './types';

export const getDailyPreview = (day: string) => request<DailyPreview>('GET', `/v1/admin/daily/${day}`);
