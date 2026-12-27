import { Redirect, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { parseReferralCode } from '@/lib/referral';
import { getApi } from '@/services/api';

/**
 * The target of a referral link outside Telegram (`/invite/join?c=<code>`). It remembers
 * who invited this player, then carries on to the normal start screen.
 */
export default function JoinInvite() {
  const { c } = useLocalSearchParams<{ c?: string }>();
  const code = c ? parseReferralCode(c) : null;

  useEffect(() => {
    if (!code) return;
    getApi()
      .referrals.claim(code)
      .catch(() => {
        // Offline or the server is down. The invite is lost, but nothing else is affected.
      });
  }, [code]);

  return <Redirect href="/" />;
}
