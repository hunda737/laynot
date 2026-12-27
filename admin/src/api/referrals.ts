import { request } from './client';
import type { AdminReferral, ReferralList, ReferralSettings, ReferralSettingsInput, ReferralStatus } from './types';

/** Editors and admins can read. */
export const getReferralSettings = () => request<ReferralSettings>('GET', '/v1/admin/referrals/settings');

/** Admin only. Applies to rewards from now on; rewards already paid are not changed. */
export const updateReferralSettings = (body: ReferralSettingsInput) => request<ReferralSettings>('PUT', '/v1/admin/referrals/settings', { body });

export interface ReferralQuery {
  status?: ReferralStatus;
  /** Matches either player's name or user id. */
  q?: string;
  flagged?: boolean;
  page?: number;
}

export const listReferrals = ({ flagged, ...rest }: ReferralQuery) =>
  request<ReferralList>('GET', '/v1/admin/referrals', { query: { ...rest, flagged: flagged ? 'true' : undefined } });

/** Admin only. Takes the reward back (the inviter's coins are removed) and ends the referral. A note is required. */
export const revokeReferral = (id: number, note: string) => request<AdminReferral>('POST', `/v1/admin/referrals/${id}/revoke`, { body: { note } });

/** Admin only. Flag or clear a referral for review. It does not change any coins. */
export const flagReferral = (id: number, flagged: boolean) => request<AdminReferral>('PATCH', `/v1/admin/referrals/${id}`, { body: { flagged } });
