import { request } from './client';
import type { DashboardSummary } from './types';

export const getDashboard = () => request<DashboardSummary>('GET', '/v1/admin/dashboard');
