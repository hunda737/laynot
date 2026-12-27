import { useEffect } from 'react';

import { hasQualified } from '@/lib/referral';
import { getApi } from '@/services/api';
import { haptic } from '@/services/haptics';
import { useProfile } from '@/hooks/useProfile';
import { useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';

/**
 * Tells the referral API when an invited player qualifies: signed up and finished their
 * first Daily Challenge. Pays the invited player's coins once. Renders nothing.
 */
export function ReferralBridge() {
  const referredBy = useSocial((s) => s.referredBy);
  const rewarded = useSocial((s) => s.refereeRewarded);
  const signedUp = !!useProfile();
  const dailiesFinished = useGame((s) => Object.keys(s.dailyHistory).length);

  useEffect(() => {
    if (!referredBy || rewarded || !hasQualified({ signedUp, dailiesFinished })) return;
    getApi()
      .referrals.reportQualified()
      .then(({ coins }) => coins > 0 && haptic.success())
      .catch(() => {
        // Offline or the server is down. The next change tries again.
      });
  }, [referredBy, rewarded, signedUp, dailiesFinished]);

  return null;
}
