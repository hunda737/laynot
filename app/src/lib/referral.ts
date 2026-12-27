import type { ClaimResult, Invitee, ReferralConfig, ReferralStatus, ReferralSummary } from '@/services/api/contracts';
import { PLAIN_CODE_RE } from './startParam';
import { randomId } from './codes';

export const REFERRAL_CODE_LENGTH = 8;

/** What the fake uses when no server has said otherwise. The real server owns these numbers. */
export const DEFAULT_REFERRAL_CONFIG: ReferralConfig = {
  enabled: true,
  referrerCoins: 40,
  refereeCoins: 30,
  dailyCap: 5,
  lifetimeCap: 50,
};

/** A new profile id. It doubles as the player's referral code, so it must pass the link rules. */
export function newProfileId(rand: () => number = Math.random): string {
  return randomId(rand, REFERRAL_CODE_LENGTH);
}

export function isReferralCode(text: string): boolean {
  return PLAIN_CODE_RE.test(text);
}

/**
 * Read a code from pasted text. Accepts a Telegram link (`startapp=f_<code>` for referrals
 * or `startapp=u_<code>` for friends; they share one code), an app
 * link (`?c=<code>`), or the bare code. Free text is not scanned: ordinary words such as
 * "startapp" are also valid code shapes.
 */
export function parseReferralCode(text: string): string | null {
  const t = text.trim().toLowerCase();
  const link = /startapp=[fu]_([0-9a-z]+)/.exec(t) ?? /[?&]c=([0-9a-z]+)/.exec(t);
  const candidate = link ? link[1] : t;
  return isReferralCode(candidate) ? candidate : null;
}

/**
 * Whether a code can be attached to this player. The same rules the server enforces:
 * not your own code, one referrer ever, only for players who have not played yet (so
 * existing players cannot farm rewards), and referrals can be switched off.
 */
export function checkClaim(opts: {
  ownCode: string;
  referredBy: string | null;
  code: string;
  config: Pick<ReferralConfig, 'enabled'>;
  /** True once the player has finished a Daily Challenge. */
  playedBefore: boolean;
}): ClaimResult {
  if (!opts.config.enabled) return { ok: false, reason: 'disabled' };
  if (!isReferralCode(opts.code)) return { ok: false, reason: 'unknown_code' };
  if (opts.code === opts.ownCode) return { ok: false, reason: 'self' };
  if (opts.referredBy) return { ok: false, reason: 'already' };
  if (opts.playedBefore) return { ok: false, reason: 'not_new' };
  return { ok: true };
}

/** A friend counts once they have signed up and finished their first Daily Challenge. */
export function hasQualified(opts: { signedUp: boolean; dailiesFinished: number }): boolean {
  return opts.signedUp && opts.dailiesFinished >= 1;
}

export function rewardedCount(invitees: readonly Invitee[], from = 0, to = Infinity): number {
  return invitees.filter((i) => i.status === 'rewarded' && i.rewardedAt !== undefined && i.rewardedAt >= from && i.rewardedAt < to).length;
}

/** How many more referrer rewards can be paid today and in total. */
export function rewardsLeft(
  invitees: readonly Invitee[],
  config: Pick<ReferralConfig, 'dailyCap' | 'lifetimeCap'>,
  dayStart: number,
  dayEnd: number,
): { today: number; total: number } {
  const total = Math.max(0, config.lifetimeCap - rewardedCount(invitees));
  const today = Math.max(0, config.dailyCap - rewardedCount(invitees, dayStart, dayEnd));
  return { today: Math.min(today, total), total };
}

export function summarize(opts: {
  code: string;
  referredBy: string | null;
  invitees: readonly Invitee[];
  config: ReferralConfig;
  dayStart: number;
  dayEnd: number;
}): ReferralSummary {
  const { invitees, config } = opts;
  const left = rewardsLeft(invitees, config, opts.dayStart, opts.dayEnd);
  const isQualified = (s: ReferralStatus) => s === 'qualified' || s === 'rewarded';
  return {
    code: opts.code,
    invited: invitees.length,
    qualified: invitees.filter((i) => isQualified(i.status)).length,
    coinsEarned: rewardedCount(invitees) * config.referrerCoins,
    leftToday: left.today,
    leftTotal: left.total,
    invitees: [...invitees].sort((a, b) => b.joinedAt - a.joinedAt),
    referredBy: opts.referredBy,
  };
}

/**
 * Move an invitee along when they qualify. The referrer is paid only while both caps
 * allow it; past a cap the friend stays "qualified" and is paid if room opens up (the
 * server does the same; the fake only runs it when a demo invitee qualifies).
 */
export function qualifyInvitee(
  invitees: readonly Invitee[],
  id: string,
  config: ReferralConfig,
  now: number,
  dayStart: number,
  dayEnd: number,
): { invitees: Invitee[]; paid: boolean } {
  const target = invitees.find((i) => i.id === id);
  if (!target || target.status === 'rewarded') return { invitees: [...invitees], paid: false };
  const left = rewardsLeft(invitees, config, dayStart, dayEnd);
  const canPay = config.enabled && left.today > 0;
  const next: Invitee = canPay ? { ...target, status: 'rewarded', rewardedAt: now } : { ...target, status: 'qualified' };
  return { invitees: invitees.map((i) => (i.id === id ? next : i)), paid: canPay };
}
