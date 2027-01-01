/* eslint-disable @typescript-eslint/no-require-imports -- each case loads the modules afresh */
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

/** The build players get: EXPO_PUBLIC_RELEASE=1 with a server address. */
function load(release: string | undefined) {
  jest.resetModules();
  process.env.EXPO_PUBLIC_API_URL = 'http://api.test';
  process.env.EXPO_PUBLIC_RELEASE = release;
  const { useGame } = require('@/store/useGameStore') as typeof import('@/store/useGameStore');
  const api = require('@/services/api') as typeof import('@/services/api');
  useGame.setState({ dataSource: 'demo' });
  return api;
}

const saved = { url: process.env.EXPO_PUBLIC_API_URL, release: process.env.EXPO_PUBLIC_RELEASE };
afterAll(() => {
  process.env.EXPO_PUBLIC_API_URL = saved.url;
  process.env.EXPO_PUBLIC_RELEASE = saved.release;
});

test('a release build is Live even for a phone that had chosen Demo', () => {
  expect(load('1').wantsLive()).toBe(true);
});

test('another build keeps the chosen mode', () => {
  expect(load(undefined).wantsLive()).toBe(false);
});
