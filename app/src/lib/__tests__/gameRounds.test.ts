/* eslint-disable @typescript-eslint/no-require-imports -- mock factories can't use imports */

import { useGame } from '@/store/useGameStore';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

describe('saved daily mini-game rounds', () => {
  beforeEach(() => useGame.getState().resetAll());

  it('keeps one round per mode and game, replaced by the next day', () => {
    const { saveRound } = useGame.getState();
    saveRound('demo:blitz', '2027-01-01', { index: 3 });
    saveRound('live:blitz', '2027-01-01', { index: 5 });
    saveRound('demo:blitz', '2027-01-02', { index: 0 });
    expect(useGame.getState().gameRounds).toEqual({
      'demo:blitz': { day: '2027-01-02', state: { index: 0 } },
      'live:blitz': { day: '2027-01-01', state: { index: 5 } },
    });
  });

  it('forgets them on reset', () => {
    useGame.getState().saveRound('demo:groups', '2027-01-01', {});
    useGame.getState().resetAll();
    expect(useGame.getState().gameRounds).toEqual({});
  });

  it('drops one round and keeps the others', () => {
    const { saveRound, clearRound } = useGame.getState();
    saveRound('demo:practice:player', '2027-01-01', {});
    saveRound('demo:player', '2027-01-01', {});
    clearRound('demo:practice:player');
    expect(Object.keys(useGame.getState().gameRounds)).toEqual(['demo:player']);
  });
});
