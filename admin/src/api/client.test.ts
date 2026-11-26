import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptSession, applyRemoteSession, configureClient, endSession, request } from './client';
import { clearTokens, getAccessToken, getRefreshToken, setAccess, setRefreshToken } from '@/auth/tokenStore';
import { apiError, json, makeSession, makeUser, mockFetch } from '@/test/helpers';

const onSessionEnded = vi.fn();
const onForbidden = vi.fn();

function signInAs(accessToken: string, refreshToken: string, expiresInMs = 15 * 60_000) {
  setAccess(accessToken, new Date(Date.now() + expiresInMs).toISOString());
  setRefreshToken(refreshToken);
}

beforeEach(() => {
  onSessionEnded.mockClear();
  onForbidden.mockClear();
  configureClient({ onSessionEnded, onForbidden });
});

afterEach(() => {
  endSession({ announce: false }); // also clears the proactive-refresh timer
  clearTokens();
  vi.unstubAllGlobals();
});

describe('refresh', () => {
  it('3 parallel 401s produce exactly one /v1/auth/refresh call, and every request is retried', async () => {
    signInAs('access-old', 'refresh-0');
    const api = mockFetch(async (call) => {
      if (call.path === '/v1/auth/refresh') {
        await new Promise((r) => setTimeout(r, 20)); // slow enough that all three 401s overlap it
        return json(200, makeSession(1));
      }
      return call.headers.Authorization === 'Bearer access-old'
        ? apiError(401, 'token_invalid', 'expired')
        : json(200, { ok: true });
    });

    const results = await Promise.all([
      request('GET', '/v1/admin/questions'),
      request('GET', '/v1/admin/reports'),
      request('GET', '/v1/admin/users'),
    ]);

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(api.count('/v1/auth/refresh')).toBe(1);
    expect(api.calls.find((c) => c.path === '/v1/auth/refresh')?.body).toEqual({ refreshToken: 'refresh-0' });
    // 3 rejected + 3 retried with the new token
    const retried = api.calls.filter((c) => c.headers.Authorization === 'Bearer access-1');
    expect(retried).toHaveLength(3);
    expect(getRefreshToken()).toBe('refresh-1');
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('does not refresh a second time when a late 401 arrives after the first refresh finished', async () => {
    signInAs('access-old', 'refresh-0');
    let firstCall = true;
    const api = mockFetch(async (call) => {
      if (call.path === '/v1/auth/refresh') return json(200, makeSession(1));
      if (call.headers.Authorization === 'Bearer access-old') {
        // The second request is rejected only after the first one's refresh has completed.
        if (!firstCall) await new Promise((r) => setTimeout(r, 50));
        firstCall = false;
        return apiError(401, 'token_invalid');
      }
      return json(200, {});
    });

    await Promise.all([request('GET', '/v1/admin/questions'), request('GET', '/v1/admin/reports')]);
    expect(api.count('/v1/auth/refresh')).toBe(1);
  });

  it('a failed refresh clears the tokens and ends the session once', async () => {
    signInAs('access-old', 'refresh-0');
    mockFetch((call) =>
      call.path === '/v1/auth/refresh' ? apiError(401, 'token_invalid') : apiError(401, 'token_invalid'),
    );

    await expect(
      Promise.all([request('GET', '/v1/admin/questions'), request('GET', '/v1/admin/reports')]),
    ).rejects.toMatchObject({ status: 401 });

    expect(getAccessToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    expect(onSessionEnded).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when the refresh fails because the network is down', async () => {
    signInAs('access-old', 'refresh-0');
    mockFetch((call) => {
      if (call.path === '/v1/auth/refresh') throw new TypeError('Failed to fetch');
      return apiError(401, 'token_invalid');
    });

    await expect(request('GET', '/v1/admin/questions')).rejects.toMatchObject({ code: 'network' });
    expect(getRefreshToken()).toBe('refresh-0');
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('refreshes before sending when the access token expires within 30 seconds', async () => {
    signInAs('access-old', 'refresh-0', 10_000);
    const api = mockFetch((call) => (call.path === '/v1/auth/refresh' ? json(200, makeSession(1)) : json(200, { ok: 1 })));

    await request('GET', '/v1/admin/questions');

    expect(api.calls.map((c) => c.path)).toEqual(['/v1/auth/refresh', '/v1/admin/questions']);
    expect(api.calls[1].headers.Authorization).toBe('Bearer access-1');
  });

  it("adopts another tab's access token instead of calling the server", async () => {
    signInAs('access-old', 'refresh-0');
    const api = mockFetch((call) => {
      if (call.headers.Authorization === 'Bearer access-old') {
        // Meanwhile another tab refreshed and broadcast its new session.
        applyRemoteSession({
          type: 'session',
          accessToken: 'access-from-other-tab',
          accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          user: makeUser(),
        });
        return apiError(401, 'token_invalid');
      }
      return json(200, { ok: true });
    });

    await expect(request('GET', '/v1/admin/questions')).resolves.toEqual({ ok: true });
    expect(api.count('/v1/auth/refresh')).toBe(0);
    expect(api.calls.at(-1)?.headers.Authorization).toBe('Bearer access-from-other-tab');
  });

  it("ends the session when another tab signs out", () => {
    signInAs('access-old', 'refresh-0');
    applyRemoteSession({ type: 'logout' });
    expect(getAccessToken()).toBeNull();
    expect(onSessionEnded).toHaveBeenCalledTimes(1);
  });
});

describe('proactive refresh', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function sessionExpiringIn(n: number, ms: number) {
    return makeSession(n, { accessTokenExpiresAt: new Date(Date.now() + ms).toISOString() });
  }

  it('refreshes about a minute before the access token expires, not before', async () => {
    vi.useFakeTimers();
    const api = mockFetch(() => json(200, sessionExpiringIn(2, 15 * 60_000)));
    acceptSession(sessionExpiringIn(1, 15 * 60_000), { announce: false });

    await vi.advanceTimersByTimeAsync(13 * 60_000 + 50_000); // 13:50 — still more than a minute left
    expect(api.count('/v1/auth/refresh')).toBe(0);

    await vi.advanceTimersByTimeAsync(20_000); // 14:10 — past the 14:00 mark
    expect(api.count('/v1/auth/refresh')).toBe(1);
    expect(getAccessToken()).toBe('access-2');
    expect(getRefreshToken()).toBe('refresh-2');
  });

  it("does not refresh in a tight loop when this device's clock is far ahead of the server's", async () => {
    vi.useFakeTimers();
    // Every token the server issues already looks about to expire to this device.
    const api = mockFetch(() => json(200, sessionExpiringIn(2, 20_000)));
    acceptSession(sessionExpiringIn(1, 20_000), { announce: false });

    await vi.advanceTimersByTimeAsync(60_000);
    // One refresh per 10 second floor, so about 6 in a minute. Without the floor it would be unbounded.
    expect(api.count('/v1/auth/refresh')).toBeGreaterThan(0);
    expect(api.count('/v1/auth/refresh')).toBeLessThanOrEqual(7);
  });
});

describe('errors', () => {
  it('turns the error envelope into an ApiError', async () => {
    signInAs('a', 'r');
    mockFetch(() => apiError(409, 'version_conflict', 'someone saved this question first (now version 4)'));
    await expect(request('PATCH', '/v1/admin/questions/gen-1', { body: {} })).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
      message: 'someone saved this question first (now version 4)',
    });
  });

  it('asks the app to refetch /me on a 403 forbidden', async () => {
    signInAs('a', 'r');
    mockFetch(() => apiError(403, 'forbidden', "you don't have access to this"));
    await expect(request('GET', '/v1/admin/users')).rejects.toMatchObject({ status: 403 });
    expect(onForbidden).toHaveBeenCalledTimes(1);
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('ends the session when the account is banned', async () => {
    signInAs('a', 'r');
    mockFetch(() => apiError(403, 'banned', 'this account is banned'));
    await expect(request('GET', '/v1/admin/questions')).rejects.toMatchObject({ code: 'banned' });
    expect(onSessionEnded).toHaveBeenCalledWith('this account is banned');
    expect(getRefreshToken()).toBeNull();
  });

  it('maps a dropped connection to a network error', async () => {
    mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(request('POST', '/v1/auth/otp/request', { auth: false, body: { phone: '0911' } })).rejects.toMatchObject({
      status: 0,
      code: 'network',
    });
  });

  it('resolves a 204 to undefined and sends no auth header on unauthenticated calls', async () => {
    const api = mockFetch(() => json(204));
    await expect(request('POST', '/v1/auth/otp/request', { auth: false, body: { phone: '0911' } })).resolves.toBeUndefined();
    expect(api.calls[0].headers.Authorization).toBeUndefined();
  });
});
