/* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs require to load fresh copies */
import { inviteFromText, inviteTarget } from '@/lib/invite';
import { signInGate } from '@/lib/signInGate';
import { decodeStartParam, encodeStartParam, type StartTarget } from '@/lib/startParam';
import type { TgWebApp } from '../telegram';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const json = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }) as Response;
const refusal = (status: number, code: string) => json(status, { error: { code, message: '' } });
const session = { accessToken: 'a', refreshToken: 'r', user: { id: 1 } };

function load() {
  process.env.EXPO_PUBLIC_API_URL = 'http://api.test';
  let mods!: {
    api: typeof import('../api');
    auth: typeof import('../api/auth');
    pending: typeof import('../pendingReferral');
    telegram: typeof import('../telegram');
    storage: typeof import('../storage');
    session: typeof import('@/store/useSessionStore').useSession;
    game: typeof import('@/store/useGameStore').useGame;
  };
  jest.isolateModules(() => {
    mods = {
      api: require('../api'),
      auth: require('../api/auth'),
      pending: require('../pendingReferral'),
      telegram: require('../telegram'),
      storage: require('../storage'),
      session: require('@/store/useSessionStore').useSession,
      game: require('@/store/useGameStore').useGame,
    };
  });
  mods.game.getState().setDataSource('live');
  return mods;
}

/** Answers the server gives, by "METHOD /path"; returns the calls made. */
function server(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const key = `${init?.method} ${new URL(String(url)).pathname}`;
    calls.push(key);
    const answer = answers[key];
    if (!answer) throw new Error('offline');
    return answer();
  });
  return calls;
}

afterEach(async () => {
  jest.restoreAllMocks();
  for (const k of ['EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_TG_BOT', 'EXPO_PUBLIC_TG_APP']) delete process.env[k];
});

const TARGETS: StartTarget[] = [
  { kind: 'duel', code: 'd4f5g6h7' },
  { kind: 'league', code: 'k3j9x2ab' },
  { kind: 'room', code: '4821' },
  { kind: 'referral', code: 'q7w1e4rt' },
  { kind: 'friend', code: 'z9y8x7w6' },
];

describe('Live never uses the on-phone fake', () => {
  it.each(['idle', 'signingIn', 'ready', 'signedOut', 'error'] as const)('while %s', (status) => {
    const { api, game, session: s } = load();
    s.setState({ status });
    const live = api.getApi();
    game.getState().setDataSource('demo');
    expect(live).not.toBe(api.getApi());
  });

  it('keeps social screens closed until there is an account', () => {
    expect(signInGate(true, 'idle')).toBe('wait');
    expect(signInGate(true, 'signingIn')).toBe('wait');
    expect(signInGate(true, 'signedOut')).toBe('telegram');
    expect(signInGate(true, 'error')).toBe('retry');
    expect(signInGate(true, 'ready')).toBe('open');
    expect(signInGate(false, 'signedOut')).toBe('open');
  });
});

describe('"Open in Telegram" keeps the invite', () => {
  it.each(TARGETS)('$kind', (target) => {
    process.env.EXPO_PUBLIC_TG_BOT = 'laynot_bot';
    process.env.EXPO_PUBLIC_TG_APP = 'play';
    const link = new URL(load().telegram.inviteLink(target)!);
    expect(link.pathname).toBe('/laynot_bot/play');
    expect(decodeStartParam(link.searchParams.get('startapp'))).toEqual(target);
  });

  it('works with only the bot name, and drops a code no link can hold', () => {
    process.env.EXPO_PUBLIC_TG_BOT = 'laynot_bot';
    const { telegram } = load();
    expect(telegram.inviteLink(TARGETS[2])).toBe('https://t.me/laynot_bot?startapp=r_4821');
    expect(telegram.inviteLink({ kind: 'duel', code: 'x'.repeat(600) })).toBe('https://t.me/laynot_bot');
  });

  it('reads the invite from the link that opened a screen', () => {
    for (const t of TARGETS) expect(inviteTarget(t.kind, t.code)).toEqual(t);
    expect(inviteTarget('room', '12')).toBeNull();
    expect(inviteTarget('referral', 'no')).toBeNull();
    expect(inviteTarget('league', undefined)).toBeNull();
  });
});

describe('pasted invites', () => {
  it.each([
    ['k3j9x2ab', 'k3j9x2ab'],
    ['  k3j9x2ab\n', 'k3j9x2ab'],
    ['https://t.me/laynot_bot/play?startapp=l_azNqOXgyYWI', 'k3j9x2ab'],
    ['http://localhost:8081/league/join?c=k3j9x2ab', 'k3j9x2ab'],
    ['Join my league!\nor enter this code in Ranks:\nk3j9x2ab', 'k3j9x2ab'],
    ['https://t.me/laynot_bot/play?startapp=r_4821', 'https://t.me/laynot_bot/play?startapp=r_4821'],
  ])('%s', (text, code) => expect(inviteFromText('league', text)).toBe(code));
});

describe('a referral waits for sign-in', () => {
  const CLAIM = 'POST /v1/referrals/claim';

  it('is kept while signed out and claimed once after', async () => {
    const { pending, session: s, storage } = load();
    const calls = server({ [CLAIM]: () => json(200, { ok: true }) });
    s.setState({ status: 'signedOut' });
    await pending.rememberReferral('q7w1e4rt');
    expect(calls).toEqual([]);
    s.setState({ status: 'ready' });
    await Promise.all([pending.claimPendingReferral(), pending.claimPendingReferral()]);
    await pending.claimPendingReferral();
    expect(calls).toEqual([CLAIM]);
    expect(await storage.gameStorage().getItem('laynot-pending-referral')).toBeNull();
  });

  it.each([
    ['offline', undefined],
    ['server error', () => refusal(503, 'error')],
    ['too many requests', () => refusal(429, 'rate_limited')],
  ])('survives: %s', async (_name, answer) => {
    const { pending, session: s } = load();
    s.setState({ status: 'ready' });
    server(answer ? { [CLAIM]: answer } : {});
    await pending.rememberReferral('q7w1e4rt');
    jest.restoreAllMocks();
    const calls = server({ [CLAIM]: () => json(200, { ok: true }) });
    await pending.claimPendingReferral();
    expect(calls).toEqual([CLAIM]);
  });

  it('is dropped when the server refuses it', async () => {
    const { pending, session: s } = load();
    s.setState({ status: 'ready' });
    const calls = server({ [CLAIM]: () => refusal(409, 'not_new') });
    await pending.rememberReferral('q7w1e4rt');
    await pending.claimPendingReferral();
    expect(calls).toEqual([CLAIM]);
  });
});

describe('a busy server does not sign the player out', () => {
  it.each([429, 500, 503])('HTTP %d', async (status) => {
    const { auth, storage, session: s } = load();
    await storage.gameStorage().setItem('laynot-refresh', 'saved');
    server({ 'POST /v1/auth/refresh': () => refusal(status, 'x') });
    await s.getState().start();
    expect(s.getState().status).toBe('error');
    expect(await storage.gameStorage().getItem('laynot-refresh')).toBe('saved');
    jest.restoreAllMocks();
    server({ 'POST /v1/auth/refresh': () => json(200, session) });
    await expect(auth.refreshSession()).resolves.toMatchObject({ accessToken: 'a' });
  });

  it('a refused session does', async () => {
    const { storage, session: s } = load();
    await storage.gameStorage().setItem('laynot-refresh', 'old');
    server({ 'POST /v1/auth/refresh': () => refusal(401, 'token_invalid') });
    await s.getState().start();
    expect(s.getState().status).toBe('signedOut');
  });
});

describe('launch links', () => {
  const g = globalThis as Record<string, unknown>;
  const before = g.sessionStorage;
  afterEach(() => {
    g.sessionStorage = before;
  });

  it('opens every kind once per launch, also when the browser session outlives the launch', () => {
    const { telegram } = load();
    const kept = new Map<string, string>();
    g.sessionStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    TARGETS.forEach((target, i) => {
      const app = { initData: `auth_date=1&hash=${i}a`, initDataUnsafe: { start_param: encodeStartParam(target) } } as TgWebApp;
      // React may render the start screen, throw that away and render it again: looking doesn't use up the link.
      expect(telegram.startTarget(app)).toEqual(target);
      expect(telegram.startTarget(app)).toEqual(target);
      telegram.markStartOpened(app);
      expect(telegram.startTarget(app)).toBeNull();
    });
  });
});

describe('the event link', () => {
  const launch = (start_param: string | undefined, search = '') => {
    window.location ??= {} as never;
    Object.defineProperty(window, 'location', { value: { search }, configurable: true });
    return { initData: `hash=${start_param}${search}`, initDataUnsafe: { start_param } } as TgWebApp;
  };

  it('never changes, because it is printed', () => {
    expect(encodeStartParam({ kind: 'event', code: 'live' })).toBe('e_live');
    expect(decodeStartParam('e_live')).toEqual({ kind: 'event', code: 'live' });
    expect(decodeStartParam('e_other')).toBeNull();
    expect(inviteTarget('event', undefined)).toEqual({ kind: 'event', code: 'live' });
  });

  it('is read from the launch, or from the address of the bot’s button', () => {
    const { telegram } = load();
    expect(telegram.launchedForEvent(launch('e_live'))).toBe(true);
    expect(telegram.launchedForEvent(launch(undefined, '?startapp=e_live'))).toBe(true);
    expect(telegram.launchedForEvent(launch('r_4821'))).toBe(false);
    expect(telegram.launchedForEvent(null)).toBe(false);
    expect(telegram.startTarget(launch(undefined, '?startapp=e_live'))).toEqual({ kind: 'event', code: 'live' });
  });

  it('counts a server from before events as no event', async () => {
    const { api } = load();
    server({ 'GET /v1/event-room': () => refusal(404, 'not_found') });
    expect(await api.getApi().rooms.event()).toEqual({ on: false, room: null, canJoin: false });
  });
});
