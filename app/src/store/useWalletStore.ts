import { create } from 'zustand';

import { dayKey, type DayKey } from '@/lib/clock';
import { REFILL_MS } from '@/lib/lives';
import { fetchWallet } from '@/services/api/core';
import type { WalletView } from '@/services/api/contracts';

/**
 * The player's lives and coins as the server holds them. Live mode reads this; Demo reads
 * the persisted game store. It is not saved: the server is the source, and it is re-read
 * after sign-in and on focus. `anchor` has the same meaning as in `lib/lives`, so the
 * heart countdown keeps ticking between reads.
 */
interface WalletState {
  loaded: boolean;
  lives: number;
  anchor: number;
  coins: number;
  xp: number;
  adsLeft: number;
  /** Day the once-a-day sponsored refill was used (learned from the server's refusal). */
  refillDay: DayKey;
  /** Take in a wallet the server just returned. */
  apply: (view: WalletView) => void;
  markRefillUsed: () => void;
  refresh: () => Promise<void>;
  clear: () => void;
}

const empty = { loaded: false, lives: 5, anchor: 0, coins: 0, xp: 0, adsLeft: 0, refillDay: '' as DayKey };

export const useWallet = create<WalletState>()((set) => ({
  ...empty,
  apply: (v) =>
    set({
      loaded: true,
      lives: v.lives,
      // The countdown started one refill period before the next life is due.
      anchor: v.nextLifeAt ? Date.parse(v.nextLifeAt) - REFILL_MS : 0,
      coins: v.coins,
      xp: v.xp,
      adsLeft: v.adsLeft,
    }),
  markRefillUsed: () => set({ refillDay: dayKey(Date.now()) }),
  refresh: async () => {
    try {
      useWallet.getState().apply(await fetchWallet());
    } catch {
      // Keep what we have; the next call tries again.
    }
  },
  clear: () => set({ ...empty }),
}));

/** Anything that returns a wallet object (rounds, games, duels...) can feed it here. */
export const applyWallet = (view: WalletView | undefined | null): void => {
  if (view) useWallet.getState().apply(view);
};
