import { request } from './client';
import type { Sponsor, SponsorInput } from './types';

export const listSponsors = () => request<{ sponsors: Sponsor[] }>('GET', '/v1/admin/sponsors');

export const createSponsor = (body: SponsorInput) => request<Sponsor>('POST', '/v1/admin/sponsors', { body });

/** Sponsors are never deleted: send `active: false` to retire one. */
export const updateSponsor = (id: number, body: SponsorInput) => request<Sponsor>('PATCH', `/v1/admin/sponsors/${id}`, { body });
