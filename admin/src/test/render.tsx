import type { ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import type { RouteObject } from 'react-router';
import type { User } from '@/api/types';
import { createQueryClient } from '@/app/queryClient';
import { AuthContext } from '@/auth/AuthProvider';
import type { AuthState } from '@/auth/AuthProvider';
import { ToastProvider } from '@/components/Toast';
import { makeUser } from './helpers';

export function fakeAuth(user: User | null = makeUser(), over: Partial<AuthState> = {}): AuthState {
  return {
    status: user ? 'authenticated' : 'anonymous',
    user,
    endedReason: null,
    signedOut: false,
    signIn: async () => undefined,
    signOut: async () => undefined,
    clearEndedReason: () => undefined,
    ...over,
  };
}

interface Options {
  user?: User | null;
  route: string;
  routes: RouteObject[];
  /** Override parts of the auth state, for example a session that just ended. */
  auth?: Partial<AuthState>;
}

/** Render routes inside the real providers, signed in as `user`, with retries off so errors show at once. */
export function renderRoutes({ user, route, routes, auth }: Options) {
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false, staleTime: 0 } });
  const router = createMemoryRouter(routes, { initialEntries: [route] });
  const utils = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AuthContext.Provider value={fakeAuth(user === undefined ? makeUser() : user, auth)}>
          <RouterProvider router={router} />
        </AuthContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...utils, router, client };
}

export function renderElement(ui: ReactElement, opts: { user?: User; route?: string } = {}) {
  return renderRoutes({ user: opts.user, route: opts.route ?? '/', routes: [{ path: '*', element: ui }] });
}
