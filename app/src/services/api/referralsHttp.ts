import type { ClaimResult, ReferralConfig, ReferralsApi, ReferralSummary } from './contracts';
import { ApiError } from './contracts';
import { request } from './http';

/** The real referral endpoints (docs/social-api-contract.md). */
export const httpReferrals: ReferralsApi = {
  getConfig: () => request<ReferralConfig>('GET', '/v1/referrals/config'),
  getSummary: () => request<ReferralSummary>('GET', '/v1/referrals/me'),
  async claim(code) {
    try {
      return await request<ClaimResult>('POST', '/v1/referrals/claim', { body: { code } });
    } catch (err) {
      // The server answers a refused claim with 409 and a reason code, so the app can show why.
      if (err instanceof ApiError && err.status === 409) {
        return { ok: false, reason: err.code as Extract<ClaimResult, { ok: false }>['reason'] };
      }
      throw err;
    }
  },
  reportQualified: () => request<{ coins: number }>('POST', '/v1/referrals/qualified'),
};
