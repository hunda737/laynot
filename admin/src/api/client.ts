// The only module that talks to the network. Every API call goes through request().
//
// Refresh rules (the server rotates the refresh token on every use, and a reused token ends the
// whole session, so the same token must never be sent twice):
//  1. Within a tab, all callers share one in-flight refresh promise.
//  2. Across tabs, a Web Lock serialises refreshes. Under the lock we re-read the refresh token
//     from localStorage, so a second tab uses the token the first tab just stored.
//  3. A tab that finds a newer access token under the lock adopts it instead of refreshing again.

import {
  clearTokens,
  getAccessExpiresAt,
  getAccessToken,
  getRefreshToken,
  setAccess,
  setRefreshToken,
} from '@/auth/tokenStore';
import { ApiError } from '@/lib/errors';
import type { ApiErrorBody, Session, User } from './types';

const BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:8080').replace(/\/+$/, '');

/** Refresh this long before the access token expires. */
const PROACTIVE_MS = 60_000;
/** A request made inside this window refreshes first (covers throttled background timers). */
const REQUEST_SKEW_MS = 30_000;
/** The proactive timer never fires sooner than this after being set. */
const MIN_TIMER_MS = 10_000;

export interface ClientHooks {
  /** The session is over (refresh failed, banned, signed out elsewhere). */
  onSessionEnded?: (reason?: string) => void;
  /** A 403 `forbidden`: the role may have changed, so refetch /v1/me. */
  onForbidden?: () => void;
  /** A new session or refreshed user is available (this tab or another). */
  onSession?: (user: User) => void;
}

let hooks: ClientHooks = {};
export function configureClient(next: ClientHooks) {
  hooks = next;
}

// --- Cross-tab messaging ----------------------------------------------------------------------

type AuthMessage =
  | { type: 'session'; accessToken: string; accessTokenExpiresAt: string; user: User }
  | { type: 'logout' };

const channel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('laynot-auth') : null;

function broadcast(msg: AuthMessage) {
  try {
    channel?.postMessage(msg);
  } catch {
    /* ignore */
  }
}

/** Apply a session another tab obtained. Exported so tests can simulate a broadcast. */
export function applyRemoteSession(msg: AuthMessage) {
  if (msg.type === 'session') {
    setAccess(msg.accessToken, msg.accessTokenExpiresAt);
    scheduleProactiveRefresh();
    hooks.onSession?.(msg.user);
  } else {
    clearLocal();
    hooks.onSessionEnded?.();
  }
}

if (channel) {
  channel.onmessage = (e: MessageEvent<AuthMessage>) => applyRemoteSession(e.data);
}

// --- Session lifecycle ------------------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | null = null;

function clearLocal() {
  if (timer) clearTimeout(timer);
  timer = null;
  clearTokens();
}

function scheduleProactiveRefresh() {
  if (timer) clearTimeout(timer);
  // The floor matters when this device's clock is far ahead of the server's: every new token would
  // already look nearly expired, and a zero delay would refresh in a tight loop. Requests made
  // inside the last 30 seconds refresh on their own anyway, so waiting a few seconds is safe.
  const delay = Math.max(getAccessExpiresAt() - PROACTIVE_MS - Date.now(), MIN_TIMER_MS);
  timer = setTimeout(() => {
    refresh(getAccessToken()).catch(() => {
      /* a failed refresh already ended the session, or the network is down and the next request retries */
    });
  }, delay);
}

/** Store a freshly issued session (sign-in or refresh) and tell the other tabs. */
export function acceptSession(session: Session, opts: { announce?: boolean } = {}) {
  setRefreshToken(session.refreshToken);
  setAccess(session.accessToken, session.accessTokenExpiresAt);
  scheduleProactiveRefresh();
  hooks.onSession?.(session.user);
  if (opts.announce !== false) {
    broadcast({
      type: 'session',
      accessToken: session.accessToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      user: session.user,
    });
  }
}

/** End the session locally, optionally telling other tabs. */
export function endSession(opts: { reason?: string; announce?: boolean } = {}) {
  clearLocal();
  if (opts.announce !== false) broadcast({ type: 'logout' });
  hooks.onSessionEnded?.(opts.reason);
}

// --- Refresh (single-flight) ------------------------------------------------------------------

let inflight: Promise<void> | null = null;

/**
 * Make sure a valid access token exists. All concurrent callers share one network call.
 * `stale` is the access token the caller found expired or rejected. If a newer one is already
 * in memory by the time we hold the lock, we adopt it instead of calling the server again.
 */
export function refresh(stale: string | null = getAccessToken()): Promise<void> {
  if (!inflight) {
    inflight = doRefresh(stale).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return fn();
  return locks.request('laynot-refresh', fn);
}

async function doRefresh(stale: string | null): Promise<void> {
  return withLock(async () => {
    // Another tab (or an earlier refresh in this one) may already have replaced the stale token.
    const current = getAccessToken();
    if (current && current !== stale && getAccessExpiresAt() - Date.now() > REQUEST_SKEW_MS) {
      return;
    }

    // Read at the last moment: this is the token the other tab stored, not the one we started with.
    const refreshToken = getRefreshToken();
    if (!refreshToken) {
      endSession({ announce: false });
      throw new ApiError(401, 'token_invalid', 'Your session has expired. Sign in again.');
    }

    try {
      const session = await send<Session>('POST', '/v1/auth/refresh', { refreshToken }, undefined);
      acceptSession(session);
    } catch (err) {
      // Only an answer from the server ends the session. A network blip keeps the stored token.
      if (err instanceof ApiError && (err.status === 401 || err.code === 'banned')) {
        endSession({ reason: err.code === 'banned' ? err.message : undefined });
      }
      throw err;
    }
  });
}

// --- Requests ---------------------------------------------------------------------------------

/** A request body that is sent as-is instead of as JSON (a CSV or picture upload). */
export class RawBody {
  constructor(
    readonly data: string | Blob,
    readonly contentType: string,
  ) {}
}

export interface RequestOptions {
  /** JSON-encoded unless it is a RawBody. */
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Send the bearer token and refresh on expiry. Off for sign-in and OTP calls. */
  auth?: boolean;
  signal?: AbortSignal;
}

/** A full address on the API, for things the browser loads itself, such as a picture. */
export const apiUrl = (path: string): string => BASE + path;

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = new URL(BASE + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

async function send<T>(
  method: string,
  path: string,
  body: unknown,
  token: string | null | undefined,
  query?: RequestOptions['query'],
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const raw = body instanceof RawBody;
  if (raw) headers['Content-Type'] = body.contentType;
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: raw ? body.data : body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'network', "Can't reach the server. Check your connection and the API address, then try again.");
  }

  if (res.status === 204) return undefined as T;

  let data: unknown = undefined;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* non-JSON body: handled below */
    }
  }

  if (!res.ok) {
    const e = (data as Partial<ApiErrorBody> | undefined)?.error;
    throw new ApiError(res.status, e?.code ?? 'internal', e?.message ?? `Request failed (${res.status})`, data);
  }
  return data as T;
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const { body, query, signal } = opts;
  if (opts.auth === false) return send<T>(method, path, body, null, query, signal);

  // About to expire (or already did, in a throttled tab): refresh first.
  if (getRefreshToken() && getAccessExpiresAt() - Date.now() < REQUEST_SKEW_MS) {
    await refresh(getAccessToken());
  }

  const used = getAccessToken();
  try {
    return await send<T>(method, path, body, used, query, signal);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return handleAuthError<T>(err, used, () => send<T>(method, path, body, getAccessToken(), query, signal));
  }
}

async function handleAuthError<T>(err: ApiError, used: string | null, retry: () => Promise<T>): Promise<T> {
  if (err.status === 401 && err.code === 'token_invalid') {
    // The token we sent was rejected: refresh once, then retry once.
    await refresh(used);
    try {
      return await retry();
    } catch (second) {
      if (second instanceof ApiError && second.status === 401) endSession();
      throw second;
    }
  }
  if (err.status === 401) {
    endSession();
  } else if (err.status === 403 && err.code === 'banned') {
    endSession({ reason: err.message });
  } else if (err.status === 403) {
    hooks.onForbidden?.();
  }
  throw err;
}
