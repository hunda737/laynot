import { useApiData } from '@/hooks/useApiData';
import { getApi } from '@/services/api';

/** Whether this player may open a live room, and an admin's choices. The server checks again when they do. */
export function useRoomOptions() {
  return useApiData('room-options', () => getApi().rooms.options());
}
