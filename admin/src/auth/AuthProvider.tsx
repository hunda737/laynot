import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as authApi from '@/api/auth';
import { acceptSession, configureClient, endSession, refresh } from '@/api/client';
import type { Role, Session, User } from '@/api/types';
import { ApiError } from '@/lib/errors';
import { getRefreshToken } from './tokenStore';

export const NO_PORTAL_ACCESS = "This account doesn't have portal access.";
const EXPIRED = 'Your session has ended. Sign in again.';
const UNREACHABLE = "Can't reach the server. Check your connection, then reload this page.";

export class PortalAccessError extends Error {
  constructor() {
    super(NO_PORTAL_ACCESS);
    this.name = 'PortalAccessError';
  }
}

type Status = 'loading' | 'authenticated' | 'anonymous';

export interface AuthState {
  status: Status;
  user: User | null;
  /** Why the last session ended, shown on the login page. */
  endedReason: string | null;
  /** True right after an explicit sign-out, so the login page doesn't remember where you were. */
  signedOut: boolean;
  signIn: (session: Session) => Promise<void>;
  signOut: () => Promise<void>;
  clearEndedReason: () => void;
}

/** Exported so tests can supply a signed-in user without running the real sign-in. */
export const AuthContext = createContext<AuthState | null>(null);

export const isStaff = (role: Role) => role === 'editor' || role === 'admin';

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>(() => (getRefreshToken() ? 'loading' : 'anonymous'));
  const [sessionUser, setSessionUser] = useState<User | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const explicitSignOut = useRef(false);

  // Wire the client's hooks before anything can call the API.
  useEffect(() => {
    configureClient({
      onSession: (user) => {
        setSessionUser(user);
        qc.setQueryData(['me'], user);
        setStatus('authenticated');
      },
      onSessionEnded: (reason) => {
        setSessionUser(null);
        qc.clear();
        setStatus('anonymous');
        setSignedOut(explicitSignOut.current);
        setEndedReason(explicitSignOut.current ? null : (reason ?? EXPIRED));
        explicitSignOut.current = false;
      },
      // A 403 on something that used to work usually means the role changed: refetch /me.
      onForbidden: () => void qc.invalidateQueries({ queryKey: ['me'] }),
    });
  }, [qc]);

  // Restore the session on load.
  useEffect(() => {
    if (!getRefreshToken()) return;
    let cancelled = false;
    refresh()
      .then(async () => {
        if (cancelled) return;
        // onSession already ran if we refreshed. If we adopted another tab's token it did not.
        const user = await qc.fetchQuery({ queryKey: ['me'], queryFn: authApi.me });
        if (cancelled) return;
        setSessionUser((u) => u ?? user);
        setStatus('authenticated');
      })
      .catch((err: unknown) => {
        // A rejected refresh already ended the session. A network failure leaves us signed out
        // for now; the stored token is kept so a reload can retry.
        if (cancelled) return;
        // Say why the sign-in page is showing when the server could not be reached.
        if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) setEndedReason(UNREACHABLE);
        setStatus((s) => (s === 'loading' ? 'anonymous' : s));
      });
    return () => {
      cancelled = true;
    };
  }, [qc]);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: authApi.me,
    enabled: status === 'authenticated',
    staleTime: 60_000,
  });
  const user = meQuery.data ?? sessionUser;

  // The server checks the role on every request, so a demotion shows up in /me.
  useEffect(() => {
    if (status === 'authenticated' && meQuery.data && !isStaff(meQuery.data.role)) {
      endSession({ reason: NO_PORTAL_ACCESS });
    }
  }, [status, meQuery.data]);

  const signIn = useCallback(async (session: Session) => {
    if (!isStaff(session.user.role)) {
      // Not staff: never keep this session.
      try {
        await authApi.logout(session.refreshToken);
      } catch {
        /* the token expires on its own */
      }
      throw new PortalAccessError();
    }
    setEndedReason(null);
    setSignedOut(false);
    acceptSession(session);
  }, []);

  const signOut = useCallback(async () => {
    const token = getRefreshToken();
    if (token) {
      try {
        await authApi.logout(token);
      } catch {
        /* sign out locally even if the server can't be reached */
      }
    }
    explicitSignOut.current = true;
    endSession();
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      status,
      user,
      endedReason,
      signedOut,
      signIn,
      signOut,
      clearEndedReason: () => setEndedReason(null),
    }),
    [status, user, endedReason, signedOut, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in user. Only call inside routes behind RequireRole. */
export function useCurrentUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('useCurrentUser called without a signed-in user');
  return user;
}
