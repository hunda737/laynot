import { LIVE_ROUND_SIZE, TOPIC_ROUND_SIZE } from '@/lib/economy';
import { useIsLive } from '@/services/api';

/** How many questions a Topic Play round has. */
export function useRoundSize(): number {
  return useIsLive() ? LIVE_ROUND_SIZE : TOPIC_ROUND_SIZE;
}
