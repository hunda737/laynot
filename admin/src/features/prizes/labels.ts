import type { PrizeAction, PrizeStatus, SkipReason } from '@/api/types';

/** The server's MinDaysForPrize (the app's MIN_DAYS_FOR_PRIZE). */
export const MIN_DAYS_FOR_PRIZE = 3;

export const REASON_LABELS: Record<SkipReason, string> = {
  no_name: 'No display name',
  not_adult: "Hasn't declared 18+",
  too_few_days: `Fewer than ${MIN_DAYS_FOR_PRIZE} days played`,
};

export const ACTION_LABELS: Record<PrizeAction, string> = {
  assigned: 'Sponsor or amounts set',
  settled: 'Winners settled',
  resettled: 'Winners worked out again',
  claimed: 'Winner gave a payout number',
  claim_updated: 'Winner changed the payout number',
  paid: 'Marked paid',
};

export const STATUS_LABELS: Record<PrizeStatus, string> = {
  awarded: 'Waiting for the winner',
  claimed: 'Ready to pay',
  paid: 'Paid',
};

export const PLACE_LABELS = ['1st', '2nd', '3rd'];
