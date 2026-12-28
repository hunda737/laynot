import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { endSession } from '@/api/client';
import type { User } from '@/api/types';
import { Layout } from '@/app/Layout';
import { clearTokens, getRefreshToken } from '@/auth/tokenStore';
import { apiError, json, makeSession, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { UsersPage } from './UsersPage';

afterEach(() => {
  endSession({ announce: false });
  clearTokens();
});

const ADMIN = makeUser({ id: 1, displayName: 'Boss', role: 'admin', username: 'admin' });
const HANNA = makeUser({ id: 2, displayName: 'Hanna', role: 'editor' });
const ABEL = makeUser({ id: 3, displayName: 'Abel', role: 'editor', username: 'abel' });
const PLAYER = makeUser({ id: 4, displayName: 'Player', role: 'player' });

function setup(me: User = ADMIN, over?: (method: string, path: string) => Response | undefined) {
  const api = mockFetch((call) => {
    const special = over?.(call.method, call.path);
    if (special) return special;
    if (call.path === '/v1/admin/users') return json(200, { users: [ADMIN, HANNA, ABEL, PLAYER], page: 1 });
    if (call.path === '/v1/admin/users/2/login') return json(200, { ...HANNA, username: 'hanna' });
    if (call.path === '/v1/admin/users/3/login') return json(200, { ...ABEL, username: undefined });
    if (call.path === '/v1/me/password') return json(200, makeSession(5, { user: me }));
    return apiError(404, 'not_found');
  });
  renderRoutes({ route: '/users', user: me, routes: [{ element: <Layout />, children: [{ path: '/users', element: <UsersPage /> }] }] });
  return { api, user: userEvent.setup() };
}

describe('logins on the Users page', () => {
  it('gives an editor a username and password', async () => {
    const { api, user } = setup();
    await user.click(await screen.findByRole('button', { name: /Set login for Hanna/ }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Username'), 'hanna');
    await user.type(dialog.getByLabelText('Password'), 'short');
    expect(dialog.getByRole('button', { name: 'Save login' })).toBeDisabled();
    await user.type(dialog.getByLabelText('Password'), '-but-longer-now');
    await user.click(dialog.getByRole('button', { name: 'Save login' }));
    expect(await screen.findByText('hanna')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({ username: 'hanna', password: 'short-but-longer-now' });
  });

  it("shows the server's reason and keeps the dialog open", async () => {
    const { user } = setup(ADMIN, (m) => (m === 'PUT' ? apiError(409, 'username_taken', 'someone else has that username') : undefined));
    await user.click(await screen.findByRole('button', { name: /Set login for Hanna/ }));
    await user.type(screen.getByLabelText('Username'), 'abel');
    await user.type(screen.getByLabelText('Password'), 'long-enough-password');
    await user.click(screen.getByRole('button', { name: 'Save login' }));
    expect(await screen.findByText('someone else has that username')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('removes a login', async () => {
    const { api, user } = setup();
    await user.click(await screen.findByRole('button', { name: /Change login for Abel/ }));
    await user.click(screen.getByRole('button', { name: 'Remove login' }));
    expect(await screen.findByRole('button', { name: /Set login for Abel/ })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'DELETE' && c.path === '/v1/admin/users/3/login')).toBe(true);
  });

  it('offers none for players or for yourself', async () => {
    setup();
    await screen.findByRole('button', { name: /Set login for Hanna/ });
    expect(screen.queryByRole('button', { name: /login for Player/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /login for Boss/ })).not.toBeInTheDocument();
  });
});

describe('your own password', () => {
  it('needs the current one, checks the repeat, and keeps this browser signed in', async () => {
    const { api, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Current password'), 'old-password');
    await user.type(dialog.getByLabelText('New password'), 'coffee-ceremony-7');
    await user.type(dialog.getByLabelText('New password again'), 'coffee');
    expect(dialog.getByText('The two passwords are different.')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Save password' })).toBeDisabled();
    await user.type(dialog.getByLabelText('New password again'), '-ceremony-7');
    await user.click(dialog.getByRole('button', { name: 'Save password' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls.find((c) => c.path === '/v1/me/password')?.body).toEqual({ currentPassword: 'old-password', newPassword: 'coffee-ceremony-7' });
    expect(getRefreshToken()).toBe('refresh-5');
  });

  it('asks for a username the first time', async () => {
    const { user } = setup({ ...ADMIN, username: undefined });
    await user.click(screen.getByRole('button', { name: 'Set a password' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Username')).toBeInTheDocument();
    expect(dialog.queryByLabelText('Current password')).not.toBeInTheDocument();
  });
});
