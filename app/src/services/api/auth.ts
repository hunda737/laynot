import { gameStorage } from '@/services/storage';
import { tg } from '@/services/telegram';
import { ApiError, type AuthSession, type Me } from './contracts';
import { request, setAccessToken } from './http';

const REFRESH_KEY = 'laynot-refresh';

/** The refresh token lives apart from the game store so a reset or a switch to Demo never wipes it by accident. */
const saved = {
  get: async (): Promise<string | null> => (await gameStorage().getItem(REFRESH_KEY)) ?? null,
  set: async (value: string): Promise<void> => void (await gameStorage().setItem(REFRESH_KEY, value)),
  clear: async (): Promise<void> => void (await gameStorage().removeItem(REFRESH_KEY)),
};

/** The server answered and said no. Being busy (429) or broken (5xx) is not a no: trying again can work. */
const refused = (e: unknown): boolean => e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429;

/** Remember a new session: the access token goes to `request`, the refresh token to storage. */
async function adopt(session: AuthSession): Promise<AuthSession> {
  setAccessToken(session.accessToken);
  await saved.set(session.refreshToken);
  return session;
}

/** Inside Telegram: the signed launch data is the login. */
export async function signInTelegram(initData: string): Promise<AuthSession> {
  return adopt(await request<AuthSession>('POST', '/v1/auth/telegram', { body: { initData }, anonymous: true }));
}

/** Swap the stored refresh token for a new pair. Null when there is none or the server refused it. A network failure or a busy server throws. */
export async function refreshSession(): Promise<AuthSession | null> {
  const refreshToken = await saved.get();
  if (!refreshToken) return null;
  try {
    return await adopt(await request<AuthSession>('POST', '/v1/auth/refresh', { body: { refreshToken }, anonymous: true }));
  } catch (e) {
    if (refused(e)) {
      await saved.clear();
      setAccessToken(null);
      return null;
    }
    throw e;
  }
}

export async function signOutRemote(): Promise<void> {
  const refreshToken = await saved.get();
  setAccessToken(null);
  await saved.clear();
  if (refreshToken) await request('POST', '/v1/auth/logout', { body: { refreshToken }, anonymous: true }).catch(() => {});
}

/** Close the account for good. Nothing is forgotten on this phone unless the server did it. */
export async function deleteAccount(): Promise<void> {
  await request('DELETE', '/v1/me');
  setAccessToken(null);
  await saved.clear();
}

export const fetchMe = (): Promise<Me> => request<Me>('GET', '/v1/me');

export const updateMe = (patch: { displayName?: string; lang?: 'en' | 'am'; adult?: boolean }): Promise<Me> =>
  request<Me>('PATCH', '/v1/me', { body: patch });

/**
 * Get a signed-in session without asking the player: the saved refresh token first, then
 * Telegram's launch data. Null means there is no account here: outside
 * Telegram there is no other way to sign in.
 */
export async function restoreSession(): Promise<AuthSession | null> {
  const resumed = await refreshSession();
  if (resumed) return resumed;
  const app = tg();
  if (app) {
    try {
      return await signInTelegram(app.initData);
    } catch (e) {
      if (refused(e)) return null; // Refused: they must reopen the app from the bot.
      throw e;
    }
  }
  return null;
}
