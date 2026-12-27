import type { AdminLeague, AdminLeagueMember } from '@/api/types';

export const league = (over: Partial<AdminLeague> = {}): AdminLeague => ({
  id: 'ab12cd',
  name: 'Office Crew',
  ownerId: 10,
  ownerName: 'Hana',
  memberCount: 3,
  status: 'open',
  createdAt: '2026-11-10T08:00:00Z',
  closedAt: null,
  ...over,
});

export const member = (over: Partial<AdminLeagueMember> = {}): AdminLeagueMember => ({
  userId: 20,
  name: 'Dawit',
  role: 'member',
  joinedAt: '2026-11-11T09:00:00Z',
  ...over,
});
