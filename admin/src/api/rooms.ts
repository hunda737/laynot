import { request } from './client';
import type { AdminRoomDetail, AdminRoomList } from './types';

/** The rooms that are open now. There is no history: a closed room is gone from this list. */
export const listRooms = () => request<AdminRoomList>('GET', '/v1/admin/rooms');

/** `id` is the game's id, not the 4-digit code: codes are reused. */
export const getRoom = (id: string) => request<AdminRoomDetail>('GET', `/v1/admin/rooms/${encodeURIComponent(id)}`);

/** Admin only. Ends the game for everyone in it. A note is required. */
export const closeRoom = (id: string, note: string) => request<undefined>('POST', `/v1/admin/rooms/${encodeURIComponent(id)}/close`, { body: { note } });

/** Admin only. Removes one player, who can't rejoin. A note is required. Returns the room as it is now. */
export const kickRoomPlayer = (id: string, userId: number, note: string) =>
  request<AdminRoomDetail>('POST', `/v1/admin/rooms/${encodeURIComponent(id)}/players/${userId}/kick`, { body: { note } });
