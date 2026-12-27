import type { Prize, PrizeEvent, PrizeWeek, PrizeWeekSummary, Sponsor } from '@/api/types';

export const WEEK = '2026-11-16';

export const sponsor = (over: Partial<Sponsor> = {}): Sponsor => ({
  id: 1,
  name: 'The PS Market',
  tagline: { en: 'Buy. Sell. Games.', am: 'ይግዙ። ይሽጡ።' },
  color: '#B5386A',
  logoUrl: '',
  linkUrl: '',
  phones: ['+251941709229'],
  active: true,
  createdAt: '2026-11-01T06:00:00Z',
  updatedAt: '2026-11-01T06:00:00Z',
  ...over,
});

export const prize = (over: Partial<Prize> = {}): Prize => ({
  id: 1,
  weekStart: WEEK,
  place: 1,
  userId: 11,
  name: 'Ayele',
  amount: 3000,
  sponsorId: 1,
  rank: 4,
  score: 1500,
  correct: 150,
  totalMs: 45_000,
  daysPlayed: 5,
  status: 'awarded',
  claimed: false,
  claimPhone: null,
  paidBy: null,
  paidByName: null,
  paidAt: null,
  paidNote: '',
  ...over,
});

export const event = (over: Partial<PrizeEvent> = {}): PrizeEvent => ({
  id: 1,
  prizeId: null,
  action: 'settled',
  actorId: null,
  actorName: null,
  note: '',
  createdAt: '2026-11-23T06:00:00Z',
  ...over,
});

/** A settled week: Ayele, Eshete and Dawit win; three players ranked above them were skipped. */
export const settledWeek = (over: Partial<PrizeWeek> = {}): PrizeWeek => ({
  weekStart: WEEK,
  weekEnd: '2026-11-22',
  final: true,
  settled: true,
  settledAt: '2026-11-23T06:00:00Z',
  settledBy: null,
  sponsor: sponsor(),
  assigned: false,
  amounts: [3000, 1500, 750],
  winners: [
    prize({ id: 1, place: 1, name: 'Ayele', amount: 3000, status: 'claimed', claimed: true, claimPhone: '+251911234567' }),
    prize({ id: 2, place: 2, userId: 12, name: 'Eshete', amount: 1500, score: 1400 }),
    prize({ id: 3, place: 3, userId: 13, name: 'Dawit', amount: 750, score: 1200, daysPlayed: 3 }),
  ],
  skipped: [
    { userId: 21, name: 'Chala', rank: 1, score: 2200, daysPlayed: 2, reasons: ['too_few_days'] },
    { userId: 22, name: '', rank: 2, score: 2000, daysPlayed: 4, reasons: ['no_name'] },
    { userId: 23, name: 'Bekele', rank: 3, score: 2000, daysPlayed: 7, reasons: ['not_adult', 'too_few_days'] },
  ],
  events: [event()],
  ...over,
});

export const summary = (over: Partial<PrizeWeekSummary> = {}): PrizeWeekSummary => ({
  weekStart: WEEK,
  weekEnd: '2026-11-22',
  final: true,
  settled: true,
  settledAt: '2026-11-23T06:00:00Z',
  sponsorName: 'The PS Market',
  winners: 3,
  claimed: 2,
  paid: 1,
  totalAmount: 5250,
  ...over,
});
