import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { SectionsPage } from './SectionsPage';

const ALL = { daily: true, categories: true, games: true, duels: true, live: true, street: false, leaderboard: true, ads: true };

function setup() {
  const api = mockFetch((call) => json(200, { sections: call.method === 'PUT' ? { ...ALL, ...(call.body as { sections: object }).sections } : ALL }));
  renderRoutes({ route: '/sections', user: makeUser({ role: 'admin' }), routes: [{ path: '/sections', element: <SectionsPage /> }] });
  return { user: userEvent.setup(), puts: () => api.calls.filter((c) => c.method === 'PUT') };
}

describe('app sections', () => {
  it('shows what is saved, and sends only what was changed', async () => {
    const { user, puts } = setup();
    expect(await screen.findByRole('switch', { name: 'Beat the Street' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('switch', { name: 'Games' }));
    await user.click(screen.getByRole('switch', { name: 'Duels' }));
    await user.click(screen.getByRole('switch', { name: 'Duels' })); // back as it was
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toMatchObject({ path: '/v1/admin/sections', body: { sections: { games: false } } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    expect(screen.getByRole('switch', { name: 'Games' })).not.toBeChecked();
  });

  it("won't save an app with nothing to play", async () => {
    const { user } = setup();
    await screen.findByRole('switch', { name: 'Games' });
    for (const name of ['Daily Challenge', 'Categories', 'Games', 'Duels', 'Live rooms']) await user.click(screen.getByRole('switch', { name }));
    expect(screen.getByRole('alert')).toHaveTextContent('at least one thing to play');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
