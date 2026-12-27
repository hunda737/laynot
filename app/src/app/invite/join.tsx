import { Redirect, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { requireSignIn } from '@/components/RequireSignIn';
import { inviteTarget } from '@/lib/invite';
import { rememberReferral } from '@/services/pendingReferral';

/**
 * The target of a referral link outside Telegram (`/invite/join?c=<code>`). It remembers
 * who invited this player, then carries on to the normal start screen.
 */
function JoinInvite() {
  const { c } = useLocalSearchParams<{ c?: string }>();
  const code = inviteTarget('referral', c)?.code;

  useEffect(() => {
    if (code) void rememberReferral(code);
  }, [code]);

  return <Redirect href="/" />;
}

export default requireSignIn(JoinInvite, 'referral');
