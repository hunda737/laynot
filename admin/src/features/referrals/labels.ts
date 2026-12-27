import type { Tone } from '@/components/Badge';
import type { ReferralStatus } from '@/api/types';

export const REFERRAL_STATUS: Record<ReferralStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for first Daily', tone: 'slate' },
  qualified: { label: 'Played, no reward', tone: 'amber' },
  rewarded: { label: 'Rewarded', tone: 'green' },
  revoked: { label: 'Revoked', tone: 'red' },
};

export const STATUS_FILTERS: { value: ReferralStatus | ''; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'pending', label: REFERRAL_STATUS.pending.label },
  { value: 'qualified', label: REFERRAL_STATUS.qualified.label },
  { value: 'rewarded', label: REFERRAL_STATUS.rewarded.label },
  { value: 'revoked', label: REFERRAL_STATUS.revoked.label },
];

export { personLabel as playerLabel } from '@/lib/format';
