import { afterEach, describe, expect, it } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { endSession } from '@/api/client';
import { createQueryClient } from '@/app/queryClient';
import { apiError, json, makeSession, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { AuthProvider } from './AuthProvider';
import { LoginPage, safeNext } from './LoginPage';
import { RequireRole } from './RequireRole';
import { clearTokens, getRefreshToken, setRefreshToken } from './tokenStore';

afterEach(() => {
  endSession({ announce: false });
  clearTokens();
});

function renderLogin(route = '/login') {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/questions', element: <div>questions page</div> },
      { path: '/reports', element: <div>reports page</div> },
    ],
    { initialEntries: [route] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}

async function signInWithCode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Use a Telegram code instead' }));
  await user.type(screen.getByLabelText('Phone number'), '0911234567');
  await user.click(screen.getByRole('button', { name: 'Send code' }));
  await user.type(await screen.findByLabelText('Code'), '123456');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('<LoginPage>', () => {
  it('says the server could not be reached when a reload cannot restore the session', async () => {
    setRefreshToken('refresh-1');
    mockFetch(() => apiError(502, 'bad_gateway'));
    renderLogin();

    expect(await screen.findByText(/can't reach the server/i)).toBeInTheDocument();
    expect(getRefreshToken()).toBe('refresh-1');
  });

  it('signs staff in and returns them to the page they were on', async () => {
    const api = mockFetch((call) => {
      if (call.path === '/v1/auth/otp/request') return json(204);
      if (call.path === '/v1/auth/otp/verify') return json(200, makeSession(1, { user: makeUser({ role: 'editor' }) }));
      return json(200, makeUser({ role: 'editor' })); // /v1/me
    });
    const router = renderLogin('/login?next=%2Freports');
    await signInWithCode(userEvent.setup());

    await waitFor(() => expect(router.state.location.pathname).toBe('/reports'));
    expect(api.calls.find((c) => c.path === '/v1/auth/otp/verify')?.body).toEqual({ phone: '0911234567', code: '123456' });
    expect(getRefreshToken()).toBe('refresh-1');
  });

  it('refuses a player: shows why, signs them out on the server and keeps no tokens', async () => {
    const api = mockFetch((call) => {
      if (call.path === '/v1/auth/otp/request') return json(204);
      if (call.path === '/v1/auth/otp/verify') return json(200, makeSession(1, { user: makeUser({ role: 'player' }) }));
      if (call.path === '/v1/auth/logout') return json(204);
      return apiError(500, 'internal');
    });
    const router = renderLogin();
    await signInWithCode(userEvent.setup());

    expect(await screen.findByRole('alert')).toHaveTextContent("This account doesn't have portal access");
    expect(api.calls.find((c) => c.path === '/v1/auth/logout')?.body).toEqual({ refreshToken: 'refresh-1' });
    expect(getRefreshToken()).toBeNull();
    expect(router.state.location.pathname).toBe('/login');
  });

  it("shows the server's message for a wrong code", async () => {
    mockFetch((call) => {
      if (call.path === '/v1/auth/otp/request') return json(204);
      return apiError(400, 'otp_invalid', 'that code is wrong or has expired');
    });
    renderLogin();
    await signInWithCode(userEvent.setup());
    expect(await screen.findByRole('alert')).toHaveTextContent('that code is wrong or has expired');
  });

  it("shows the server's message when codes are requested too fast", async () => {
    mockFetch(() => apiError(429, 'rate_limited', 'wait a minute before asking for another code'));
    renderLogin();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use a Telegram code instead' }));
    await user.type(screen.getByLabelText('Phone number'), '0911234567');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('wait a minute before asking for another code');
  });

  it('starts a 60 second wait before the code can be sent again', async () => {
    mockFetch(() => json(204));
    renderLogin();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use a Telegram code instead' }));
    await user.type(screen.getByLabelText('Phone number'), '0911234567');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    const resend = await screen.findByRole('button', { name: /resend code in/i });
    expect(resend).toBeDisabled();
    expect(resend).toHaveTextContent(/resend code in (59|60)s/i);
  });
});

describe('username and password', () => {
  const fill = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText('Username'), 'hanna');
    await user.type(screen.getByLabelText('Password'), 'coffee-ceremony-7');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
  };

  it('is what the page opens with, and signs staff in', async () => {
    const api = mockFetch((call) => json(200, call.path === '/v1/auth/password' ? makeSession(1) : makeUser()));
    const router = renderLogin('/login?next=%2Freports');
    await fill(userEvent.setup());
    await waitFor(() => expect(router.state.location.pathname).toBe('/reports'));
    expect(api.calls.find((c) => c.path === '/v1/auth/password')?.body).toEqual({ username: 'hanna', password: 'coffee-ceremony-7' });
    expect(getRefreshToken()).toBe('refresh-1');
  });

  it('says when they are wrong, and stays on the page', async () => {
    mockFetch(() => apiError(401, 'login_invalid', 'Wrong username or password'));
    const router = renderLogin();
    await fill(userEvent.setup());
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password');
    expect(router.state.location.pathname).toBe('/login');
    expect(getRefreshToken()).toBeNull();
  });

  it('can switch to a Telegram code and back', async () => {
    mockFetch(() => json(204));
    renderLogin();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use a Telegram code instead' }));
    expect(screen.getByLabelText('Phone number')).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use a username and password' }));
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });
});

describe('the code step', () => {
  it('points to Telegram and does not say whether the number has an account', async () => {
    mockFetch(() => json(204));
    renderLogin();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use a Telegram code instead' }));
    await user.type(screen.getByLabelText('Phone number'), '0911234567');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await screen.findByLabelText('Code');
    expect(screen.getByText(/belongs to a staff account, the Laynot bot has sent/i)).toBeInTheDocument();
    expect(screen.getByText(/No code\? Open the Laynot bot/i)).toBeInTheDocument();
    expect(screen.queryByText(/we sent/i)).not.toBeInTheDocument();
  });
});

describe('why the session ended', () => {
  it('tells a banned user why when the ban lands on a loaded page', () => {
    renderRoutes({ user: null, route: '/login', routes: [{ path: '/login', element: <LoginPage /> }], auth: { endedReason: 'this account is banned' } });
    expect(screen.getByText('this account is banned')).toBeInTheDocument();
  });

  it('after a reload, a refresh the server rejects goes to /login (remembering the page) with a message', async () => {
    setRefreshToken('stale-token');
    mockFetch(() => apiError(401, 'token_invalid', 'refresh token is invalid or expired'));
    const router = renderGuarded('/questions?status=draft');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?next=%2Fquestions%3Fstatus%3Ddraft');
    expect(await screen.findByText(/session has ended/i)).toBeInTheDocument();
    expect(getRefreshToken()).toBeNull();
  });

  it('after a reload, a valid refresh token restores the session without asking for a code', async () => {
    setRefreshToken('good-token');
    const api = mockFetch((call) => (call.path === '/v1/auth/refresh' ? json(200, makeSession(7, { user: makeUser({ role: 'editor' }) })) : json(200, makeUser({ role: 'editor' }))));
    const router = renderGuarded('/questions');
    expect(await screen.findByText('protected content')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/questions');
    expect(api.calls.find((c) => c.path === '/v1/auth/refresh')?.body).toEqual({ refreshToken: 'good-token' });
    expect(getRefreshToken()).toBe('refresh-7');
  });

  it('keeps the stored token when the refresh fails only because the network is down', async () => {
    setRefreshToken('good-token');
    mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    renderGuarded('/questions');
    await waitFor(() => expect(screen.queryByText(/restoring your session/i)).not.toBeInTheDocument());
    expect(getRefreshToken()).toBe('good-token'); // a reload can try again
  });

  it('keeps a signed-in editor out of the Users page (admin only)', async () => {
    setRefreshToken('good-token');
    mockFetch((call) => (call.path === '/v1/auth/refresh' ? json(200, makeSession(8, { user: makeUser({ role: 'editor' }) })) : json(200, makeUser({ role: 'editor' }))));
    renderGuarded('/users', 'admin');
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument();
  });
});

function renderGuarded(route: string, role: 'editor' | 'admin' = 'editor') {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      {
        path: '*',
        element: (
          <RequireRole role={role}>
            <div>protected content</div>
          </RequireRole>
        ),
      },
    ],
    { initialEntries: [route] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe('safeNext', () => {
  it('only follows paths inside the portal', () => {
    expect(safeNext('/reports?status=open')).toBe('/reports?status=open');
    expect(safeNext(null)).toBe('/dashboard');
    expect(safeNext('https://evil.example')).toBe('/dashboard');
    expect(safeNext('//evil.example')).toBe('/dashboard');
    expect(safeNext('/login')).toBe('/dashboard');
  });
});
