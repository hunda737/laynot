import { request } from './client';
import type { AdminRoomDetail, AdminRoomList, LiveEvent, RoomGameDetail, RoomGameList } from './types';

/** The rooms that are open now. A closed room leaves this list; its game, if it had started, is in the history. */
export const listRooms = () => request<AdminRoomList>('GET', '/v1/admin/rooms');

/** Games that have ended, the latest first. */
export const listRoomGames = (page: number) => request<RoomGameList>('GET', `/v1/admin/room-history?page=${page}`);

export const getRoomGame = (id: string) => request<RoomGameDetail>('GET', `/v1/admin/room-history/${encodeURIComponent(id)}`);

/** `id` is the game's id, not the 4-digit code: codes are reused. */
export const getRoom = (id: string) => request<AdminRoomDetail>('GET', `/v1/admin/rooms/${encodeURIComponent(id)}`);

/** Admin only. Ends the game for everyone in it. A note is required. */
export const closeRoom = (id: string, note: string) => request<undefined>('POST', `/v1/admin/rooms/${encodeURIComponent(id)}/close`, { body: { note } });

/** Admin only. Removes one player, who can't rejoin. A note is required. Returns the room as it is now. */
export const kickRoomPlayer = (id: string, userId: number, note: string) =>
  request<AdminRoomDetail>('POST', `/v1/admin/rooms/${encodeURIComponent(id)}/players/${userId}/kick`, { body: { note } });

export const getEvent = () => request<LiveEvent>('GET', '/v1/admin/event-room');

/** Admin only. The event link opens this room from now on. Null ends the event. */
export const setEvent = (gameId: string | null) => request<LiveEvent>('PUT', '/v1/admin/event-room', { body: { gameId } });
