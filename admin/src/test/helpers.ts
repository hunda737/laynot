import { vi } from 'vitest';
import type { Session, User } from '@/api/types';

export function makeUser(over: Partial<User> = {}): User {
  return {
    id: 1,
    displayName: 'Test Editor',
    phone: '+251911000001',
    lang: 'en',
    tzOffset: 180,
    adult: true,
    role: 'editor',
    status: 'active',
    telegram: null,
    createdAt: '2026-01-01T00:00:00Z',
    lastSeenAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

export function makeSession(n: number, over: Partial<Session> = {}): Session {
  return {
    accessToken: `access-${n}`,
    accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    refreshToken: `refresh-${n}`,
    refreshTokenExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    user: makeUser(),
    isNew: false,
    ...over,
  };
}

export interface RecordedCall {
  method: string;
  path: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

export function json(status: number, body?: unknown): Response {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function apiError(status: number, code: string, message = code): Response {
  return json(status, { error: { code, message } });
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Replace global fetch with a recorder that answers through `handler`. */
export function mockFetch(handler: Handler) {
  const calls: RecordedCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const call: RecordedCall = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      // JSON bodies are recorded parsed. Anything else (a CSV upload) is kept as the raw string.
      body: typeof init?.body === 'string' ? parseBody(init.body) : undefined,
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn, count: (path: string) => calls.filter((c) => c.path === path).length };
}
