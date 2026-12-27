import { Redirect, type Href } from 'expo-router';
import { useEffect, useState } from 'react';

import type { StartTarget } from '@/lib/startParam';
import { rememberReferral } from '@/services/pendingReferral';
import { takeStartTarget } from '@/services/telegram';
import { useGame } from '@/store/useGameStore';

export default function Index() {
  const onboarded = useGame((s) => s.onboarded);
  const markOnboarded = useGame((s) => s.markOnboarded);
  // Opened from a Telegram link to a duel, league or room: go straight there.
  // A referral link is different: the new player still sees the welcome tour.
  const [target] = useState(takeStartTarget);
  const goTo = target && target.kind !== 'referral' ? target : null;

  // Remember who invited this player. The API refuses your own code and a second referrer.
  useEffect(() => {
    if (target?.kind === 'referral') void rememberReferral(target.code);
  }, [target]);

  // A friend's link skips the welcome tour; they can still sign up later.
  useEffect(() => {
    if (goTo && !onboarded) markOnboarded();
  }, [goTo, onboarded, markOnboarded]);

  if (goTo) return <Redirect href={startHref(goTo)} />;
  return <Redirect href={onboarded ? '/home' : '/welcome'} />;
}

function startHref(target: StartTarget): Href {
  if (target.kind === 'duel') return { pathname: '/duel/join', params: { c: target.code } };
  if (target.kind === 'league') return { pathname: '/league/join', params: { c: target.code } };
  if (target.kind === 'friend') return { pathname: '/friends/add', params: { c: target.code } };
  return { pathname: '/live/[code]', params: { code: target.code } };
}
