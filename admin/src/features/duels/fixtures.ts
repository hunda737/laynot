import type { AdminDuel, AdminDuelDetail } from '@/api/types';

export const duel = (over: Partial<AdminDuel> = {}): AdminDuel => ({
  id: 'k3j9',
  category: 'mixed',
  level: 'mixed',
  status: 'finished',
  challengerId: 10,
  challengerName: 'Hana',
  opponentId: 20,
  opponentName: 'Dawit',
  challengerScore: 620,
  opponentScore: 480,
  winnerId: 10,
  createdAt: '2026-11-10T08:00:00Z',
  finishedAt: '2026-11-10T09:30:00Z',
  ...over,
});

export const detail = (over: Partial<AdminDuelDetail> = {}): AdminDuelDetail => ({
  duel: duel(),
  questions: ['q1', 'q2', 'q3'],
  challengerAnswers: [
    { mark: 'correct', points: 150 },
    { mark: 'correct', points: 120 },
    { mark: 'wrong', points: 0 },
  ],
  opponentAnswers: [
    { mark: 'correct', points: 110 },
    { mark: 'timeout', points: 0 },
    { mark: 'correct', points: 130 },
  ],
  voidNote: null,
  ...over,
});
