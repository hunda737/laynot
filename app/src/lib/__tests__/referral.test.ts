import type { Invitee } from '@/services/api/contracts';
import {
  checkClaim,
  DEFAULT_REFERRAL_CONFIG,
  hasQualified,
  newProfileId,
  parseReferralCode,
  qualifyInvitee,
  rewardsLeft,
  summarize,
} from '../referral';
import { seeded } from '../rng';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-14T10:00:00Z');
const DAY_START = NOW - (NOW % DAY);
const DAY_END = DAY_START + DAY;
const config = DEFAULT_REFERRAL_CONFIG;

const invitee = (id: string, over: Partial<Invitee> = {}): Invitee => ({ id, name: id, status: 'pending', joinedAt: NOW - DAY, ...over });

describe('referral codes', () => {
  it('makes profile ids that pass the link rules', () => {
    const id = newProfileId(seeded('x'));
    expect(id).toMatch(/^[0-9a-z]{8}$/);
  });

  it('finds a code inside pasted text', () => {
    expect(parseReferralCode('Join me! https://t.me/bot/app?startapp=f_k3j9x2ab')).toBe('k3j9x2ab');
    expect(parseReferralCode('Add me https://t.me/bot/app?startapp=u_k3j9x2ab')).toBe('k3j9x2ab');
    expect(parseReferralCode('K3J9X2AB')).toBe('k3j9x2ab');
    expect(parseReferralCode('hi')).toBeNull();
  });
});

describe('checkClaim', () => {
  const base = { ownCode: 'mycode123', referredBy: null, code: 'k3j9x2ab', config, playedBefore: false };

  it('accepts a friend code', () => {
    expect(checkClaim(base)).toEqual({ ok: true });
  });
  it('refuses your own code', () => {
    expect(checkClaim({ ...base, code: 'mycode123' })).toEqual({ ok: false, reason: 'self' });
  });
  it('allows one referrer only', () => {
    expect(checkClaim({ ...base, referredBy: 'other123' })).toEqual({ ok: false, reason: 'already' });
  });
  it('refuses players who have already played', () => {
    expect(checkClaim({ ...base, playedBefore: true })).toEqual({ ok: false, reason: 'not_new' });
  });
  it('refuses malformed codes and a switched-off program', () => {
    expect(checkClaim({ ...base, code: 'ab' })).toEqual({ ok: false, reason: 'unknown_code' });
    expect(checkClaim({ ...base, config: { enabled: false } })).toEqual({ ok: false, reason: 'disabled' });
  });
});

describe('qualifying', () => {
  it('needs sign-up and a finished Daily', () => {
    expect(hasQualified({ signedUp: true, dailiesFinished: 1 })).toBe(true);
    expect(hasQualified({ signedUp: false, dailiesFinished: 3 })).toBe(false);
    expect(hasQualified({ signedUp: true, dailiesFinished: 0 })).toBe(false);
  });

  it('pays the referrer when a friend qualifies', () => {
    const out = qualifyInvitee([invitee('a')], 'a', config, NOW, DAY_START, DAY_END);
    expect(out.paid).toBe(true);
    expect(out.invitees[0]).toMatchObject({ status: 'rewarded', rewardedAt: NOW });
  });

  it('never pays the same friend twice', () => {
    const first = qualifyInvitee([invitee('a')], 'a', config, NOW, DAY_START, DAY_END);
    const again = qualifyInvitee(first.invitees, 'a', config, NOW + 1000, DAY_START, DAY_END);
    expect(again.paid).toBe(false);
    expect(again.invitees[0].rewardedAt).toBe(NOW);
  });

  it('holds the reward at the daily cap but still marks the friend qualified', () => {
    const capped = { ...config, dailyCap: 1 };
    const paidToday = invitee('a', { status: 'rewarded', rewardedAt: NOW - 1000 });
    const out = qualifyInvitee([paidToday, invitee('b')], 'b', capped, NOW, DAY_START, DAY_END);
    expect(out.paid).toBe(false);
    expect(out.invitees.find((i) => i.id === 'b')?.status).toBe('qualified');
  });

  it('pays nothing when referrals are switched off', () => {
    const out = qualifyInvitee([invitee('a')], 'a', { ...config, enabled: false }, NOW, DAY_START, DAY_END);
    expect(out.paid).toBe(false);
  });
});

describe('caps and summary', () => {
  it('counts what is left today and in total', () => {
    const list = [
      invitee('a', { status: 'rewarded', rewardedAt: NOW - 1000 }),
      invitee('b', { status: 'rewarded', rewardedAt: NOW - 2 * DAY }),
    ];
    expect(rewardsLeft(list, { dailyCap: 5, lifetimeCap: 50 }, DAY_START, DAY_END)).toEqual({ today: 4, total: 48 });
    expect(rewardsLeft(list, { dailyCap: 5, lifetimeCap: 2 }, DAY_START, DAY_END)).toEqual({ today: 0, total: 0 });
  });

  it('summarizes with newest invitees first', () => {
    const list = [
      invitee('old', { status: 'rewarded', rewardedAt: NOW - 1000, joinedAt: NOW - 3 * DAY }),
      invitee('new', { joinedAt: NOW - 1000 }),
    ];
    const s = summarize({ code: 'mycode123', referredBy: null, invitees: list, config, dayStart: DAY_START, dayEnd: DAY_END });
    expect(s).toMatchObject({ invited: 2, qualified: 1, coinsEarned: config.referrerCoins });
    expect(s.invitees.map((i) => i.id)).toEqual(['new', 'old']);
  });
});
