import type { AdminRoom, AdminRoomDetail, AdminRoomPlayer, RoomGame, RoomGameDetail, RoomGamePlayer } from '@/api/types';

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

export const game = (over: Partial<RoomGame> = {}): RoomGame => ({
  id: '4821-lk3j9x',
  code: '4821',
  hostId: 10,
  hostName: 'Hana',
  category: '',
  poolId: null,
  poolName: '',
  poolIds: [],
  poolNames: [],
  maxPlayers: 20,
  questions: 7,
  createdAt: '2026-11-10T08:00:00Z',
  startedAt: '2026-11-10T08:02:00Z',
  endedAt: '2026-11-10T08:05:00Z',
  ended: 'finished',
  players: 3,
  ...over,
});

export const gamePlayer = (over: Partial<RoomGamePlayer> = {}): RoomGamePlayer => ({
  userId: 10,
  name: 'Hana',
  host: true,
  left: false,
  rank: 1,
  score: 290,
  correct: 2,
  coins: 35,
  ...over,
});

export const gameDetail = (over: Partial<RoomGameDetail> = {}): RoomGameDetail => ({
  game: game(),
  players: [gamePlayer(), gamePlayer({ userId: 20, name: 'Dawit', host: false, rank: 2, score: 150, correct: 1, coins: 5 }), gamePlayer({ userId: 30, name: null, host: false, left: true, rank: null, score: 0, correct: 0, coins: 0 })],
  questions: [{ index: 0, questionId: 'geo-01', text: { en: 'What is the capital of Kenya?', am: 'x' }, right: 2, wrong: 1, noAnswer: 0 }],
  ...over,
});
