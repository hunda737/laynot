import { request } from './client';
import type { AttentionItem, PoolHealth } from './types';

export const getPoolHealth = () => request<PoolHealth>('GET', '/v1/admin/pool/health');

export const getAttention = () => request<{ questions: AttentionItem[] }>('GET', '/v1/admin/questions/attention');
