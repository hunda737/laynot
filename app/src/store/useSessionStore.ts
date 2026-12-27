import { create } from 'zustand';

import { fetchMe, restoreSession, signOutRemote } from '@/services/api/auth';
import { ApiError, type AuthSession, type Me } from '@/services/api/contracts';
import { API_URL, setAccessToken, setRefresher } from '@/services/api/http';

/**
 * Who is signed in to the server. Only used in Live mode; Demo never touches it.
 * idle: not tried yet. signingIn: working. ready: have a token. signedOut: the player must enter a phone code.
 * error: the server could not be reached.
 */
export type SessionStatus = 'idle' | 'signingIn' | 'ready' | 'signedOut' | 'error';

interface SessionState {
  status: SessionStatus;
  user: Me | null;
  /** True once the first sign-in attempt after launch has finished. Until then the app shows a spinner, not half-empty screens. */
  launched: boolean;
  /** Try to sign in without asking: saved refresh token, then Telegram. */
  start: () => Promise<void>;
  /** Adopt a session the sign-in form just got. */
  accept: (session: AuthSession) => void;
  signOut: () => Promise<void>;
  /** Back to idle (leaving Live mode). Keeps the saved refresh token for next time. */
  pause: () => void;
}

let starting: Promise<void> | null = null;

export const useSession = create<SessionState>()((set) => ({
  status: 'idle',
  user: null,
  launched: false,

  start: () => {
    if (!API_URL) return Promise.resolve();
    starting ??= (async () => {
      set({ status: 'signingIn' });
      try {
        const session = await restoreSession();
        if (!session) set({ status: 'signedOut', user: null, launched: true });
        else set({ status: 'ready', user: session.user, launched: true });
      } catch {
        // Not `launched`: at startup the root layout then offers a retry, or Demo mode.
        set({ status: 'error' });
      } finally {
        starting = null;
      }
    })();
    return starting;
  },

  accept: (session) => set({ status: 'ready', user: session.user, launched: true }),

  signOut: async () => {
    await signOutRemote();
    set({ status: 'signedOut', user: null });
  },

  pause: () => {
    setAccessToken(null);
    set({ status: 'idle', user: null });
  },
}));

// A call that gets a 401 asks for a fresh token. If none can be had, the player is signed out.
setRefresher(async () => {
  try {
    const session = await restoreSession();
    if (session) {
      useSession.setState({ status: 'ready', user: session.user });
      return session.accessToken;
    }
    useSession.setState({ status: 'signedOut', user: null });
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
  }
  return null;
});

export const refreshUser = async (): Promise<void> => {
  if (useSession.getState().status !== 'ready') return;
  try {
    useSession.setState({ user: await fetchMe() });
  } catch {
    // Keep the last known user.
  }
};
