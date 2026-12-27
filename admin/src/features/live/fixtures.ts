import type { AdminRoom, AdminRoomDetail, AdminRoomPlayer } from '@/api/types';

export const room = (over: Partial<AdminRoom> = {}): AdminRoom => ({
  id: '4821-lk3j9x',
  code: '4821',
  hostId: 10,
  hostName: 'Hana',
  phase: 'question',
  index: 2,
  total: 7,
  players: 3,
  maxPlayers: 20,
  createdAt: '2026-11-10T08:00:00Z',
  startedAt: '2026-11-10T08:02:00Z',
  ...over,
});

export const player = (over: Partial<AdminRoomPlayer> = {}): AdminRoomPlayer => ({
  userId: 10,
  name: 'Hana',
  host: true,
  connected: true,
  score: 290,
  correct: 2,
  ...over,
});

export const detail = (over: Partial<AdminRoomDetail> = {}): AdminRoomDetail => ({
  room: room(),
  players: [player(), player({ userId: 20, name: 'Dawit', host: false, score: 150, correct: 1 }), player({ userId: 30, name: null, host: false, connected: false, score: 0, correct: 0 })],
  ...over,
});
