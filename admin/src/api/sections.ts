import { request } from './client';

/** The parts of the app an admin can hide. The server refuses any other id. */
export type SectionId = 'daily' | 'categories' | 'games' | 'duels' | 'live' | 'street' | 'leaderboard' | 'ads';
export type Sections = Record<SectionId, boolean>;

export const getSections = () => request<{ sections: Sections }>('GET', '/v1/sections').then((r) => r.sections);
export const putSections = (sections: Partial<Sections>) =>
  request<{ sections: Sections }>('PUT', '/v1/admin/sections', { body: { sections } }).then((r) => r.sections);
