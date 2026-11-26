// The access token lives in memory. The refresh token lives in localStorage so a reload (or a
// second tab) can restore the session. That is an accepted trade-off for an internal tool.

const REFRESH_KEY = 'laynot.refreshToken';

let accessToken: string | null = null;
let accessExpiresAt = 0; // epoch ms

const listeners = new Set<() => void>();
function notify() {
  listeners.forEach((fn) => fn());
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getAccessExpiresAt(): number {
  return accessExpiresAt;
}

/** Always read from storage: another tab may have rotated the token since we last looked. */
export function getRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_KEY);
  } catch {
    return null;
  }
}

export function setAccess(token: string, expiresAtIso: string) {
  accessToken = token;
  const t = Date.parse(expiresAtIso);
  accessExpiresAt = Number.isNaN(t) ? Date.now() + 15 * 60_000 : t;
  notify();
}

export function setRefreshToken(token: string) {
  try {
    localStorage.setItem(REFRESH_KEY, token);
  } catch {
    /* storage unavailable: the session just won't survive a reload */
  }
}

export function clearTokens() {
  accessToken = null;
  accessExpiresAt = 0;
  try {
    localStorage.removeItem(REFRESH_KEY);
  } catch {
    /* ignore */
  }
  notify();
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
