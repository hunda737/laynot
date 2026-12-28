import { router, usePathname } from 'expo-router';
import { useEffect } from 'react';

import { sectionOfPath } from '@/lib/sections';
import { useWantsLive } from '@/services/api';
import { useSections, useSectionsStore } from '@/store/useSectionsStore';

/**
 * Learns which sections an admin has hidden, and sends a player who follows an old link into one to Home.
 * It asks at launch and on Home only, so nobody is taken out of a game that has started. Renders nothing.
 */
export function SectionGuard() {
  const path = usePathname();
  const live = useWantsLive();
  const shown = useSections();
  const id = sectionOfPath(path);
  const closed = id !== null && !shown[id];
  const atHome = path === '/home';

  useEffect(() => {
    if (live) void useSectionsStore.getState().refresh();
  }, [live, atHome]);

  useEffect(() => {
    if (closed) router.replace('/home');
  }, [closed]);

  return null;
}
