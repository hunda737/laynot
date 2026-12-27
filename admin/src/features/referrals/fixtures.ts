import type { AdminReferral, ReferralSettings } from '@/api/types';

export const settings = (over: Partial<ReferralSettings> = {}): ReferralSettings => ({
  enabled: true,
  referrerCoins: 40,
  refereeCoins: 30,
  dailyCap: 5,
  lifetimeCap: 50,
  limits: { maxCoins: 1000, maxDailyCap: 100, maxLifetimeCap: 1000 },
  ...over,
});

export const referral = (over: Partial<AdminReferral> = {}): AdminReferral => ({
  id: 1,
  referrerId: 10,
  referrerName: 'Hana',
  refereeId: 20,
  refereeName: 'Dawit',
  status: 'rewarded',
  flagged: false,
  flagReason: null,
  coinsPaid: 40,
  createdAt: '2026-11-10T08:00:00Z',
  rewardedAt: '2026-11-11T09:00:00Z',
  ...over,
});
