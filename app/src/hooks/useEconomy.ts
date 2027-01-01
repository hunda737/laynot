import { useEffect } from 'react';

import { dayKey } from '@/lib/clock';
import { AD_DAILY_CAP } from '@/lib/economy';
import { settleLives, type LivesView } from '@/lib/lives';
import { useIsLive } from '@/services/api';
import { RELEASE } from '@/lib/release';
import { claimAdLife, claimSponsoredRefill } from '@/services/api/core';
import { ApiError } from '@/services/api/contracts';
import { refillMsOf, useGame } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';
import { applyWallet, useWallet } from '@/store/useWalletStore';
import { useNow } from './useNow';

/**
 * Keeps the server wallet loaded while in Live mode: after sign-in and every minute, so the
 * hearts and coins shown match the server even if the player used the app elsewhere.
 * Mount once, high up. Renders nothing.
 */
export function useWalletSync(): void {
  const live = useIsLive();
  const ready = useSession((s) => s.status === 'ready');
  // Sharing a phone can move the player to another account, with its own wallet.
  const userId = useSession((s) => s.user?.id);
  const refresh = useWallet((s) => s.refresh);
  const clear = useWallet((s) => s.clear);
  useEffect(() => {
    if (!live || !ready) {
      clear();
      return;
    }
    void refresh();
    const id = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(id);
  }, [live, ready, userId, refresh, clear]);
}

/** Coins to show: the server's in Live, this phone's in Demo. */
export function useCoins(): number {
  const live = useIsLive();
  const local = useGame((s) => s.coins);
  const server = useWallet((s) => s.coins);
  return live ? server : local;
}

/** Lives with refills applied, updated every second, plus the current time. */
export function useLives(): LivesView & { now: number } {
  const live = useIsLive();
  const localLives = useGame((s) => s.lives);
  const localAnchor = useGame((s) => s.livesAnchor);
  const fastRefill = useGame((s) => s.fastRefill);
  const serverLives = useWallet((s) => s.lives);
  const serverAnchor = useWallet((s) => s.anchor);
  const now = useNow(1000);
  const lives = live ? serverLives : localLives;
  const anchor = live ? serverAnchor : localAnchor;
  return { ...settleLives({ lives, anchor }, now, refillMsOf({ fastRefill: live ? false : fastRefill })), now };
}

export function useAdsLeft(): number {
  const live = useIsLive();
  const ads = useGame((s) => s.ads);
  const serverLeft = useWallet((s) => s.adsLeft);
  const today = dayKey(useNow(15_000));
  // A release build offers no reward ads until there is a real ad network to confirm them.
  if (RELEASE) return 0;
  return live ? serverLeft : AD_DAILY_CAP - (ads.day === today ? ads.count : 0);
}

/** Today's sponsored refill is used up. */
export function useRefillUsed(now: number): boolean {
  const live = useIsLive();
  const local = useGame((s) => s.sponsoredRefillDay === dayKey(now));
  const server = useWallet((s) => s.refillDay === dayKey(now));
  return live ? server : local;
}

/** Ask the server for the life a finished ad earns. False when the cap or full hearts refuse it. */
export async function liveAdLife(): Promise<boolean> {
  try {
    applyWallet(await claimAdLife());
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) throw e;
    await useWallet.getState().refresh();
    return false;
  }
}

/** The once-a-day sponsored refill on the server. False when already claimed or hearts are full. */
export async function liveSponsoredRefill(): Promise<boolean> {
  try {
    applyWallet(await claimSponsoredRefill());
    useWallet.getState().markRefillUsed();
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'already_claimed') useWallet.getState().markRefillUsed();
    if (e instanceof ApiError && e.status === 0) throw e;
    await useWallet.getState().refresh();
    return false;
  }
}
