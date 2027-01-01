import { useMemo } from 'react';

import { dayKey } from '@/lib/clock';
import { profileGaps, type ProfileGaps } from '@/lib/completeProfile';
import { useIsLive, useWantsLive } from '@/services/api';
import { signupScreen } from '@/lib/signupScreen';
import { isTelegram } from '@/services/telegram';
import { useGame, type Profile } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';

/**
 * The signed-up player, or null for a guest. Demo: the profile saved on this phone. Live: the
 * server account, so a Telegram player who never saw the sign-up form still has a name. "Signed
 * up" means a display name, as on the server.
 */
export function useProfile(): Profile | null {
  const live = useIsLive();
  const wants = useWantsLive();
  const local = useGame((s) => s.profile);
  const user = useSession((s) => s.user);
  return useMemo(() => {
    // Signed out in Live is a guest: a name saved on this phone in Demo is not this player's account.
    if (!live) return wants ? null : local;
    if (!user?.displayName) return null;
    return {
      name: user.displayName,
      phone: user.phone?.replace(/^\+251/, '') ?? '',
      adult: user.adult,
      joinedDay: user.createdAt ? dayKey(Date.parse(user.createdAt)) : '',
    };
  }, [live, wants, local, user]);
}

const NO_GAPS: ProfileGaps = { phone: false, adult: false };

/**
 * What a Telegram player's account still lacks. They are signed in with a name from the start, so
 * `useProfile` alone never asks them for a phone or age. Nothing is missing outside Telegram or in Demo.
 */
export function useProfileGaps(): ProfileGaps {
  const live = useIsLive();
  const user = useSession((s) => s.user);
  return useMemo(() => (live && isTelegram() ? profileGaps(user) : NO_GAPS), [live, user]);
}

/** Live mode outside Telegram: "Sign up" can only mean "open the bot", so prompts should say that. */
export function useNeedsTelegram(): boolean {
  return signupScreen(useWantsLive(), isTelegram()) === 'openTelegram';
}
