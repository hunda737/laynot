/* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs require to load fresh copies */
import type { Me } from '../api/contracts';
import type { TgWebApp } from '../telegram';

const mockSaved = new Map<string, string>();
jest.mock('@/services/storage', () => ({
  gameStorage: () => ({
    getItem: async (k: string) => mockSaved.get(k) ?? null,
    setItem: async (k: string, v: string) => void mockSaved.set(k, v),
    removeItem: async (k: string) => void mockSaved.delete(k),
  }),
}));

// The build fixes the platform to a phone in tests, where tg() is always null: hand over the fake app instead.
let mockApp: TgWebApp | null = null;
jest.mock('@/services/telegram', () => {
  const real = jest.requireActual('@/services/telegram');
  return { ...real, tg: () => mockApp, requestTelegramContact: () => real.requestTelegramContact(mockApp) };
});

const PHONE = '+251911234567';
const account = (over: Partial<Me> = {}): Me => ({
  id: 1, displayName: 'Hana', phone: null, lang: 'en', adult: false, role: 'player', status: 'active', telegram: { id: 77 }, ...over,
});

interface Call { method: string; path: string; auth?: string; body?: unknown }

/** The app inside Telegram, against a small stand-in for the server. */
function setup(opts: { version?: number; shared?: boolean; throws?: boolean; onShare?: () => void } = {}) {
  const calls: Call[] = [];
  const server = { users: { tokenA: account() } as Record<string, Me | undefined>, telegramLogin: 'tokenA' };
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const auth = (init?.headers as Record<string, string>).Authorization?.replace('Bearer ', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init?.method ?? 'GET', path, auth, body });
    const reply = (status: number, value: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(value) }) as Response;
    const denied = reply(401, { error: { code: 'token_invalid', message: 'no' } });
    if (path === '/v1/auth/refresh') return denied;
    if (path === '/v1/auth/telegram') {
      const token = server.telegramLogin;
      return reply(200, { accessToken: token, refreshToken: `r-${token}`, user: server.users[token], isNew: false });
    }
    const user = auth ? server.users[auth] : undefined;
    if (!user || path !== '/v1/me') return denied;
    if (init?.method === 'PATCH') Object.assign(user, body);
    return reply(200, { ...user });
  });

  const requestContact = jest.fn((cb?: (shared: boolean) => void) => {
    if (opts.throws) throw new Error('WebAppContactRequested');
    opts.onShare?.();
    cb?.(opts.shared ?? true);
  });
  mockApp = { initData: 'signed', isVersionAtLeast: (v: string) => (opts.version ?? 9) >= Number(v), requestContact } as Partial<TgWebApp> as TgWebApp;

  process.env.EXPO_PUBLIC_API_URL = 'http://api.test';
  let mods!: {
    profile: typeof import('../telegramProfile');
    session: typeof import('@/store/useSessionStore');
    http: typeof import('../api/http');
  };
  jest.isolateModules(() => {
    mods = { http: require('../api/http'), session: require('@/store/useSessionStore'), profile: require('../telegramProfile') };
  });
  mods.http.setAccessToken('tokenA');
  mods.session.useSession.setState({ status: 'ready', user: account() });
  return { ...mods, server, calls, requestContact, user: () => mods.session.useSession.getState().user };
}

const quick = { sleep: async () => {}, tries: 3 };

afterEach(() => {
  jest.restoreAllMocks();
  mockSaved.clear();
  mockApp = null;
  delete process.env.EXPO_PUBLIC_API_URL;
});

it('puts the number and 18+ on the current account, and never uses a text-message code', async () => {
  const s = setup({ onShare: () => (s.server.users.tokenA!.phone = PHONE) });
  const edits = await s.profile.saveDetails(account(), { name: 'Hana', adult: true });
  await expect(s.profile.sharePhone(account(), edits, quick)).resolves.toBe('saved');
  expect(s.user()).toMatchObject({ id: 1, phone: PHONE, adult: true });
  expect(s.calls.some((c) => c.path.includes('otp') || c.path.includes('phone'))).toBe(false);
  // No request carries a number: only Telegram and the bot handle it.
  expect(s.calls.every((c) => !JSON.stringify(c.body ?? '').includes('phone'))).toBe(true);
});

it('follows the player to the merged account and keeps what they changed', async () => {
  const s = setup({
    onShare: () => {
      // The server closed account 1 and moved the Telegram sign-in to the older phone account.
      s.server.users = { tokenB: account({ id: 2, displayName: 'Old name', phone: PHONE, adult: true }) };
      s.server.telegramLogin = 'tokenB';
    },
  });
  const edits = await s.profile.saveDetails(account(), { name: 'New name', adult: false });
  await expect(s.profile.sharePhone(account(), edits, quick)).resolves.toBe('saved');
  expect(s.user()).toMatchObject({ id: 2, phone: PHONE, displayName: 'New name', adult: true });
});

it.each([
  ['declined', { shared: false }],
  ['unsupported', { version: 6.8 }],
  ['unsupported', { throws: true }],
])('reports %s without waiting for a number', async (result, opts) => {
  const s = setup(opts);
  await expect(s.profile.sharePhone(account(), {}, quick)).resolves.toBe(result);
  expect(s.calls).toEqual([]);
});

it('says pending when the number does not arrive: the yes from Telegram is not proof', async () => {
  const s = setup();
  await expect(s.profile.sharePhone(account(), {}, quick)).resolves.toBe('pending');
  expect(s.calls).toHaveLength(3);
  expect(s.user()?.phone).toBeNull();
});

it('edits name and 18+ later, sending only what changed', async () => {
  const s = setup();
  await s.profile.saveDetails(account({ adult: true }), { name: 'Hana', adult: false });
  expect(s.calls).toEqual([expect.objectContaining({ method: 'PATCH', body: { adult: false } })]);
  await s.profile.saveDetails(account(), { name: 'Hana', adult: false });
  expect(s.calls).toHaveLength(1);
});
