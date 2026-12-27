import { useEffect } from 'react';

import { hasQualified } from '@/lib/referral';
import { getApi, useWantsLive } from '@/services/api';
import { haptic } from '@/services/haptics';
import { claimPendingReferral } from '@/services/pendingReferral';
import { useApiReady } from '@/hooks/useApiData';
import { useProfile } from '@/hooks/useProfile';
import { useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';

/**
 * Claims an invite that was saved before the player was signed in, and tells the referral API when an invited player qualifies: signed up and finished their
 * first Daily Challenge. Pays the invited player's coins once. Renders nothing.
 */
export function ReferralBridge() {
  const referredBy = useSocial((s) => s.referredBy);
  const rewarded = useSocial((s) => s.refereeRewarded);
  const signedUp = !!useProfile();
  const dailiesFinished = useGame((s) => Object.keys(s.dailyHistory).length);
  const live = useWantsLive();
  const ready = useApiReady();

  useEffect(() => {
    if (live && ready) void claimPendingReferral();
  }, [live, ready]);

  useEffect(() => {
    if (!ready || !referredBy || rewarded || !hasQualified({ signedUp, dailiesFinished })) return;
    getApi()
      .referrals.reportQualified()
      .then(({ coins }) => coins > 0 && haptic.success())
      .catch(() => {
        // Offline or the server is down. The next change tries again.
      });
  }, [ready, referredBy, rewarded, signedUp, dailiesFinished]);

  return null;
}
