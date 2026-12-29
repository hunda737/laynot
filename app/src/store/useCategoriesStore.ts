import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { BUILT_IN, closedIds, parseCategories, type Category } from '@/lib/categories';
import { wantsLive } from '@/services/api';
import { request } from '@/services/api/http';

const MIN_GAP_MS = 30_000;
let askedAt = 0;

interface CategoriesState {
  /** The server's list, in its order. Kept on the phone for the next launch; null until the server has answered once. */
  list: Category[] | null;
  /** Ask the server. Keeps the last answer when it can't be reached, and asks at most twice a minute. */
  refresh: () => Promise<void>;
}

export const useCategoriesStore = create<CategoriesState>()(
  persist(
    (set) => ({
      list: null,
      refresh: async () => {
        if (Date.now() - askedAt < MIN_GAP_MS) return;
        askedAt = Date.now();
        try {
          const list = parseCategories(await request('GET', '/v1/categories', { anonymous: true }));
          if (list) set({ list });
        } catch {
          askedAt = 0;
        }
      },
    }),
    { name: 'laynot-categories', storage: createJSONStorage(() => AsyncStorage), partialize: (s) => ({ list: s.list }) },
  ),
);

/** Built-in categories to leave out of a new game made on this phone. Demo leaves out none. */
export function closedNow(): string[] {
  return wantsLive() ? closedIds(useCategoriesStore.getState().list ?? BUILT_IN) : [];
}
