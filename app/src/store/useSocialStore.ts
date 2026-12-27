import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { newProfileId } from '@/lib/referral';
import type { Invitee } from '@/services/api/contracts';
import { gameStorage } from '@/services/storage';

/**
 * Social data that a server will own once one exists: who you are to other players, who
 * invited you, and the people who joined through your link. Today this is the on-phone
 * fake's memory. It is kept apart from the game store so that moving it to a server
 * later does not touch coins, lives or progress.
 */
interface SocialState {
  /** Stable id for this player. It is also the player's referral code. */
  profileId: string;
  /** The code of whoever invited this player. Set once, never changed. */
  referredBy: string | null;
  /** True once the coins for being invited have been paid. */
  refereeRewarded: boolean;
  /** Friends who joined through this player's link (demo only until a server exists). */
  invitees: Invitee[];
  /** This player's friends. `id` is the friend's code; `botId` is the demo player standing in for them. */
  friends: { id: string; botId: string; addedAt: number }[];
}

interface SocialActions {
  setReferredBy: (code: string) => void;
  markRefereeRewarded: () => void;
  setInvitees: (invitees: Invitee[]) => void;
  setFriends: (friends: SocialState['friends']) => void;
  /** Forget everything, with a fresh id, as if this were a new install. */
  reset: () => void;
}

const initialState = (): SocialState => ({
  profileId: newProfileId(),
  referredBy: null,
  refereeRewarded: false,
  invitees: [],
  friends: [],
});

export const useSocial = create<SocialState & SocialActions>()(
  persist(
    (set) => ({
      ...initialState(),
      setReferredBy: (code) => set((s) => (s.referredBy ? s : { referredBy: code })),
      markRefereeRewarded: () => set({ refereeRewarded: true }),
      setInvitees: (invitees) => set({ invitees }),
      setFriends: (friends) => set({ friends }),
      reset: () => set(initialState()),
    }),
    {
      name: 'laynot-social',
      version: 1,
      storage: createJSONStorage(gameStorage),
    },
  ),
);
