import { useEffect, useState } from 'react';

import { askAgainMs } from '@/lib/lobby';
import { getApi, useWantsLive, type EventStatus } from '@/services/api';
import { useApiReady } from './useApiData';

/**
 * The event room, asked for again every few seconds. Null until the first answer. `eager` asks often even when
 * no event is on, for a player who came by the event link. A failed try keeps the last answer.
 */
export function useEventRoom(eager = false): EventStatus | null {
  const ready = useApiReady();
  const live = useWantsLive();
  const [event, setEvent] = useState<EventStatus | null>(null);

  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let on = false;
    const ask = async () => {
      try {
        const next = await getApi().rooms.event();
        if (stopped) return;
        on = next.on;
        setEvent(next);
      } catch {
        // Offline for a moment. Ask again.
      }
      if (!stopped) timer = setTimeout(ask, askAgainMs(eager || on));
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ready, live, eager]);

  return event;
}
