import type { RoomOptions } from '@/services/api';
import { againChoice, playedPools, togglePool, topicPools } from '../liveTopic';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const ACTIVE = 1;
const options: RoomOptions = {
  canCreate: true,
  canChoose: true,
  minPlayers: 2,
  maxPlayers: 20,
  questions: 7,
  minQuestions: 3,
  maxQuestions: 20,
  pools: [],
  categories: [],
};

describe('choosing pools', () => {
  it('reads one pool, several, or both forms, once each', () => {
    expect(topicPools({})).toEqual([]);
    expect(topicPools({ poolId: 4 })).toEqual([4]);
    expect(topicPools({ poolId: 4, poolIds: [5, 4] })).toEqual([4, 5]);
  });

  it('plays the active pool when nothing is chosen, but not beside a category', () => {
    expect(playedPools({}, ACTIVE)).toEqual([ACTIVE]);
    expect(playedPools({}, undefined)).toEqual([]);
    expect(playedPools({ category: 'science' }, ACTIVE)).toEqual([]);
  });

  it('adds and removes pools, sending a single one the way older servers know', () => {
    const two = togglePool({}, 2, ACTIVE);
    expect(two).toEqual({ poolIds: [ACTIVE, 2] });
    expect(togglePool(two, ACTIVE, ACTIVE)).toEqual({ poolId: 2 });
    expect(togglePool(two, 2, ACTIVE)).toEqual({});
    expect(togglePool({ poolId: 2 }, 2, ACTIVE)).toEqual({});
    expect(togglePool({}, 2, undefined)).toEqual({ poolId: 2 });
  });

  it('replaces a category', () => {
    expect(togglePool({ category: 'science' }, 2, ACTIVE)).toEqual({ poolId: 2 });
    expect(togglePool({ category: 'science' }, ACTIVE, ACTIVE)).toEqual({});
  });
});

describe('play again', () => {
  const last = { maxPlayers: 50, total: 12, topic: { poolIds: [2, 3] } };
  it('keeps the size, the number of questions and the pools', () => {
    expect(againChoice(options, last)).toEqual({ poolIds: [2, 3], maxPlayers: 20, questions: 12 });
  });
  it('sends nothing for someone who may not choose, and no number to a server that would not know it', () => {
    expect(againChoice({ ...options, canChoose: false }, last)).toBeUndefined();
    expect(againChoice({ ...options, maxQuestions: undefined }, last)).toEqual({ poolIds: [2, 3], maxPlayers: 20 });
  });
});
