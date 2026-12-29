import { ApiError } from './contracts';

/** The server address. Unset means "no server": the app runs on its on-phone fake. */
export const API_URL: string | undefined = process.env.EXPO_PUBLIC_API_URL || undefined;

/**
 * Sent with every call: this build can draw a question's picture, and takes the categories from the server. For a
 * client that doesn't say so, such as an older copy of the app still open on someone's phone, a server leaves out
 * picture questions and categories that copy has no name for.
 */
const CAN_SHOW = { pictures: '1', categories: '1' };

export function addCanShow(url: URL): void {
  for (const [k, v] of Object.entries(CAN_SHOW)) url.searchParams.set(k, v);
}

let token: string | null = null;

/** Gets a fresh access token (or null if the session is over). Registered by the session code; kept here so `request` needs no import of it. */
type Refresher = () => Promise<string | null>;
let refresher: Refresher | null = null;
let refreshing: Promise<string | null> | null = null;

export function setRefresher(fn: Refresher | null): void {
  refresher = fn;
}

/** One refresh at a time: parallel calls that all got a 401 share the same attempt. */
function refreshOnce(): Promise<string | null> {
  if (!refresher) return Promise.resolve(null);
  refreshing ??= refresher().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Set after sign-in. The real login flow arrives with the backend; until then the fake is used. */
export function setAccessToken(value: string | null): void {
  token = value;
}

/** The token for the live socket's first message. A browser can't send headers on a WebSocket. */
export function getAccessToken(): string | null {
  return token;
}

interface Options {
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
  /** Sign-in calls: no bearer header and no refresh-and-retry on 401. */
  anonymous?: boolean;
}

/** One JSON call. Failures become `ApiError` with the server's code, or status 0 / `network`. */
export async function request<T>(method: string, path: string, opts: Options = {}): Promise<T> {
  try {
    return await send<T>(method, path, opts);
  } catch (e) {
    // An expired access token (15 minutes): refresh once and replay the call.
    if (e instanceof ApiError && e.status === 401 && !opts.anonymous && refresher) {
      const fresh = await refreshOnce();
      if (fresh) return send<T>(method, path, opts);
    }
    throw e;
  }
}

async function send<T>(method: string, path: string, opts: Options): Promise<T> {
  if (!API_URL) throw new ApiError(0, 'no_server', 'No server is configured.');
  const url = new URL(path, API_URL);
  addCanShow(url);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token && !opts.anonymous ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: fall through to the generic error below.
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `Request failed (${res.status}).`);
  }
  return data as T;
}
