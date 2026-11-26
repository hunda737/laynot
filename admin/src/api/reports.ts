import { request } from './client';
import type { ReportList, ReportStatusFilter } from './types';

export const listReports = (params: { status?: ReportStatusFilter; question?: string; page?: number }) =>
  request<ReportList>('GET', '/v1/admin/reports', {
    query: { status: params.status, question: params.question, page: params.page && params.page > 1 ? params.page : undefined },
  });

export const resolveReport = (id: number, status: 'resolved' | 'dismissed') =>
  request<undefined>('POST', `/v1/admin/reports/${id}/resolve`, { body: { status } });
