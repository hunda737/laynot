import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMemo } from 'react';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { hiddenSections, sectionFlags, type SectionFlags, type SectionId } from '@/lib/sections';
import { useWantsLive } from '@/services/api';
import { request } from '@/services/api/http';

const MIN_GAP_MS = 30_000;
let askedAt = 0;

interface SectionsState {
  /** Kept on the phone, so the next launch starts with the last known answer instead of flashing a hidden part. */
  hidden: SectionId[];
  /** Ask the server. Keeps the last answer when it can't be reached, and asks at most twice a minute. */
  refresh: () => Promise<void>;
}

export const useSectionsStore = create<SectionsState>()(
  persist(
    (set) => ({
      hidden: [],
      refresh: async () => {
        if (Date.now() - askedAt < MIN_GAP_MS) return;
        askedAt = Date.now();
        try {
          set({ hidden: hiddenSections(await request('GET', '/v1/sections', { anonymous: true })) });
        } catch {
          askedAt = 0;
        }
      },
    }),
    { name: 'laynot-sections', storage: createJSONStorage(() => AsyncStorage), partialize: (s) => ({ hidden: s.hidden }) },
  ),
);

/** Which sections to show. Demo shows everything. */
export function useSections(): SectionFlags {
  const live = useWantsLive();
  const hidden = useSectionsStore((s) => s.hidden);
  return useMemo(() => sectionFlags(live ? hidden : []), [live, hidden]);
}
