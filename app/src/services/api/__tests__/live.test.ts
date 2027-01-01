/* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs require to load fresh copies */
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const BASE = 'http://api.test';

function json(status: number, body: unknown) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as Response;
}

/** Fresh copies of the modules, as if the app was built with (or without) a server address. */
function load(apiUrl: string | undefined) {
  if (apiUrl) process.env.EXPO_PUBLIC_API_URL = apiUrl;
  else delete process.env.EXPO_PUBLIC_API_URL;
  let mods!: {
    http: typeof import('../http');
    api: typeof import('../index');
    game: typeof import('@/store/useGameStore');
    session: typeof import('@/store/useSessionStore');
  };
  jest.isolateModules(() => {
    mods = {
      http: require('../http'),
      api: require('../index'),
      game: require('@/store/useGameStore'),
      session: require('@/store/useSessionStore'),
    };
  });
  return mods;
}

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.EXPO_PUBLIC_API_URL;
});

describe('request: expired access token', () => {
  it('refreshes once and replays the call with the new token', async () => {
    const { http } = load(BASE);
    http.setAccessToken('old');
    http.setRefresher(async () => {
      http.setAccessToken('new');
      return 'new';
    });
    const seen: (string | undefined)[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      seen.push(auth);
      return auth === 'Bearer new' ? json(200, { ok: true }) : json(401, { error: { code: 'token_invalid', message: 'expired' } });
    });
    await expect(http.request('GET', '/v1/wallet')).resolves.toEqual({ ok: true });
    expect(seen).toEqual(['Bearer old', 'Bearer new']);
  });

  it('shares one refresh between calls that fail together', async () => {
    const { http } = load(BASE);
    http.setAccessToken('old');
    const refresher = jest.fn(async () => {
      http.setAccessToken('new');
      return 'new';
    });
    http.setRefresher(refresher);
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      (init?.headers as Record<string, string>)?.Authorization === 'Bearer new' ? json(200, {}) : json(401, { error: { code: 'token_invalid', message: '' } }),
    );
    await Promise.all([http.request('GET', '/v1/wallet'), http.request('GET', '/v1/me')]);
    expect(refresher).toHaveBeenCalledTimes(1);
  });

  it('gives up with the 401 when the session is over', async () => {
    const { http } = load(BASE);
    http.setRefresher(async () => null);
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json(401, { error: { code: 'token_invalid', message: 'expired' } }));
    await expect(http.request('GET', '/v1/me')).rejects.toMatchObject({ status: 401, code: 'token_invalid' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not refresh sign-in calls and sends no bearer header on them', async () => {
    const { http } = load(BASE);
    http.setAccessToken('tok');
    const refresher = jest.fn(async () => 'x');
    http.setRefresher(refresher);
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json(401, { error: { code: 'token_invalid', message: '' } }));
    await expect(http.request('POST', '/v1/auth/refresh', { body: {}, anonymous: true })).rejects.toMatchObject({ status: 401 });
    expect(refresher).not.toHaveBeenCalled();
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBeUndefined();
  });
});

describe('deleting the account', () => {
  function loadAuth() {
    load(BASE);
    let mods!: { auth: typeof import('../auth'); http: typeof import('../http') };
    jest.isolateModules(() => {
      mods = { auth: require('../auth'), http: require('../http') };
    });
    mods.http.setAccessToken('tok');
    return mods;
  }

  it('asks the server, then drops the token', async () => {
    const { auth, http } = loadAuth();
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 204, text: async () => '' } as Response);
    await auth.deleteAccount();
    expect(new URL(fetchMock.mock.calls[0][0] as string).pathname).toBe('/v1/me');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('DELETE');
    expect(http.getAccessToken()).toBeNull();
  });

  it('stays signed in when the server does not delete it', async () => {
    const { auth, http } = loadAuth();
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(json(500, { error: { code: 'error', message: '' } }));
    await expect(auth.deleteAccount()).rejects.toMatchObject({ status: 500 });
    expect(http.getAccessToken()).toBe('tok');
  });
});

describe('reporting a question', () => {
  it('posts the reason and note for that question', async () => {
    load(BASE);
    let core!: typeof import('../core');
    jest.isolateModules(() => {
      core = require('../core');
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json(201, { reported: true }));
    await expect(core.reportQuestion('books-1', 'typo', 'spelling')).resolves.toEqual({ reported: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(new URL(url as string).pathname).toBe('/v1/questions/books-1/report');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ reason: 'typo', note: 'spelling' });
  });
});

describe('Demo / Live switch', () => {
  it('uses the on-phone fake in Demo and the server in Live', () => {
    const { api, game } = load(BASE);
    game.useGame.getState().setDataSource('demo');
    expect(api.isLive()).toBe(false);
    const demo = api.getApi();
    game.useGame.getState().setDataSource('live');
    expect(api.isLive()).toBe(true);
    expect(api.getApi()).not.toBe(demo);
  });

  it('plays on the phone while signed out, since signing up is optional', () => {
    const { api, game, session } = load(BASE);
    game.useGame.getState().setDataSource('live');
    session.useSession.setState({ status: 'ready' });
    expect(api.isLive()).toBe(true);
    session.useSession.setState({ status: 'signedOut' });
    expect(api.isLive()).toBe(false);
    expect(api.wantsLive()).toBe(true);
  });

  it('is always Demo when no server address was built in', () => {
    const { api, game } = load(undefined);
    game.useGame.getState().setDataSource('live');
    expect(game.useGame.getState().dataSource).toBe('demo');
    expect(api.isLive()).toBe(false);
  });

  it('keeps the chosen source when progress is reset', () => {
    const { game } = load(BASE);
    game.useGame.getState().setDataSource('demo');
    game.useGame.getState().resetAll();
    expect(game.useGame.getState().dataSource).toBe('demo');
  });
});
