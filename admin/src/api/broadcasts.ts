import { RawBody, request } from './client';
import type { Broadcast, BroadcastInput, BroadcastList } from './types';

export const listBroadcasts = () => request<BroadcastList>('GET', '/v1/admin/broadcasts');

export const createBroadcast = (body: BroadcastInput) => request<Broadcast>('POST', '/v1/admin/broadcasts', { body });

export const cancelBroadcast = (id: number) => request<Broadcast>('POST', `/v1/admin/broadcasts/${id}/cancel`);

export const uploadBroadcastImage = (file: File) =>
  request<{ id: number }>('POST', '/v1/admin/broadcast-images', { body: new RawBody(file, file.type) });
