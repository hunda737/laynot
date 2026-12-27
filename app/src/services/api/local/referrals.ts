import { dayKey, DAY_MS, parseDayKey } from '@/lib/clock';
import { rewardKey } from '@/lib/economy';
import { checkClaim, DEFAULT_REFERRAL_CONFIG, hasQualified, qualifyInvitee, summarize } from '@/lib/referral';
import { nowTs, useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import type { Invitee, ReferralsApi } from '../contracts';

/** Start and end of today on the phone's clock (moved by the demo day offset). */
function today(): { dayStart: number; dayEnd: number; now: number } {
  const now = nowTs();
  const dayStart = parseDayKey(dayKey(now)).getTime();
  return { dayStart, dayEnd: dayStart + DAY_MS, now };
}

/**
 * The referral server, played by the phone. It enforces the same rules the real server
 * must: one referrer per player, no self-referral, and the same caps. It cannot see other
 * phones, so friends who join through your link only show up through the demo controls.
 */
export const localReferrals: ReferralsApi = {
  async getConfig() {
    return DEFAULT_REFERRAL_CONFIG;
  },

  async getSummary() {
    const { profileId, referredBy, invitees } = useSocial.getState();
    const { dayStart, dayEnd } = today();
    return summarize({ code: profileId, referredBy, invitees, config: DEFAULT_REFERRAL_CONFIG, dayStart, dayEnd });
  },

  async claim(code) {
    const { profileId, referredBy, setReferredBy } = useSocial.getState();
    const playedBefore = Object.keys(useGame.getState().dailyHistory).length > 0;
    const result = checkClaim({ ownCode: profileId, referredBy, code, config: DEFAULT_REFERRAL_CONFIG, playedBefore });
    if (result.ok) setReferredBy(code);
    return result;
  },

  async reportQualified() {
    const social = useSocial.getState();
    if (!social.referredBy || social.refereeRewarded) return { coins: 0 };
    const game = useGame.getState();
    const qualified = hasQualified({ signedUp: !!game.profile, dailiesFinished: Object.keys(game.dailyHistory).length });
    if (!qualified) return { coins: 0 };
    const coins = game.grantReward(rewardKey('referral', 'me', social.referredBy), DEFAULT_REFERRAL_CONFIG.refereeCoins);
    social.markRefereeRewarded();
    return { coins };
  },
};

// ---------- Demo controls ----------
// Real friends joining on other phones is the server's job. These stand in for it.

const DEMO_NAMES = ['Hana', 'Dawit', 'Selam', 'Yonas', 'Meron', 'Abel'];

/** A demo friend joins through the player's link. Returns their name. */
export function demoInviteeJoins(): string {
  const { invitees, setInvitees } = useSocial.getState();
  const name = DEMO_NAMES[invitees.length % DEMO_NAMES.length];
  const invitee: Invitee = { id: `demo-${invitees.length + 1}`, name, status: 'pending', joinedAt: nowTs() };
  setInvitees([invitee, ...invitees]);
  return name;
}

/** The oldest pending demo friend plays their first Daily. Returns the coins the player earned, or null if none is waiting. */
export function demoInviteeQualifies(): { name: string; coins: number } | null {
  const { invitees, setInvitees } = useSocial.getState();
  const target = [...invitees].reverse().find((i) => i.status === 'pending');
  if (!target) return null;
  const { dayStart, dayEnd, now } = today();
  const out = qualifyInvitee(invitees, target.id, DEFAULT_REFERRAL_CONFIG, now, dayStart, dayEnd);
  setInvitees(out.invitees);
  const coins = out.paid ? useGame.getState().grantReward(rewardKey('referral', target.id), DEFAULT_REFERRAL_CONFIG.referrerCoins) : 0;
  return { name: target.name, coins };
}
