/* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs require to load fresh copies */
import { signupScreen } from '@/lib/signupScreen';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.EXPO_PUBLIC_API_URL;
  delete process.env.EXPO_PUBLIC_TG_BOT;
  delete process.env.EXPO_PUBLIC_TG_APP;
});

function load<T>(get: () => T): T {
  let out!: T;
  jest.isolateModules(() => {
    out = get();
  });
  return out;
}

it('has a phone form only in Demo', () => {
  expect(signupScreen(true, true)).toBe('telegramProfile');
  expect(signupScreen(true, false)).toBe('openTelegram');
  expect(signupScreen(false, false)).toBe('demoForm');
  expect(signupScreen(false, true)).toBe('demoForm');
});

it.each([
  ['laynot_bot', 'play', 'https://t.me/laynot_bot/play'],
  ['laynot_bot', '', 'https://t.me/laynot_bot'],
  ['', '', null],
])('links to the bot (%s, %s)', (bot, app, link) => {
  process.env.EXPO_PUBLIC_TG_BOT = bot;
  process.env.EXPO_PUBLIC_TG_APP = app;
  const { botLink } = load(() => require('../telegram') as typeof import('../telegram'));
  expect(botLink()).toBe(link);
});

it('outside Telegram, Live without a saved session is signed out and asks the server for nothing', async () => {
  process.env.EXPO_PUBLIC_API_URL = 'http://api.test';
  const fetchMock = jest.spyOn(globalThis, 'fetch');
  const { useSession } = load(() => require('@/store/useSessionStore') as typeof import('@/store/useSessionStore'));
  await useSession.getState().start();
  expect(useSession.getState().status).toBe('signedOut');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('has no way left to ask for a phone code', () => {
  const auth = load(() => require('../api/auth') as Record<string, unknown>);
  expect(Object.keys(auth).filter((k) => /otp|code/i.test(k))).toEqual([]);
});
