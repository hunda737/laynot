import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminLeague, AdminLeagueMember } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { league, member } from './fixtures';
import { LeagueDetailPage } from './LeagueDetailPage';
import { LeaguesPage } from './LeaguesPage';

const routes = [
  { path: '/leagues', element: <LeaguesPage /> },
  { path: '/leagues/:id', element: <LeagueDetailPage /> },
];
const render = (route: string, role: 'admin' | 'editor' = 'admin') => renderRoutes({ route, routes, user: makeUser({ role }) });

async function table(name: RegExp) {
  const t = await screen.findByRole('table', { name });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return t;
}

/** A stateful stand-in for the league endpoints. */
function serve(initialLeague: AdminLeague, initialMembers: AdminLeagueMember[]) {
  let current = initialLeague;
  let members = initialMembers;
  return mockFetch((call) => {
    if (call.path === '/v1/admin/leagues' && call.method === 'GET') return json(200, { leagues: [current] });
    const remove = /^\/v1\/admin\/leagues\/[^/]+\/members\/(\d+)\/remove$/.exec(call.path);
    if (remove && call.method === 'POST') {
      members = members.filter((m) => m.userId !== Number(remove[1]));
      current = { ...current, memberCount: members.length };
      return json(200, { league: current, members });
    }
    if (call.path.endsWith('/close') && call.method === 'POST') {
      current = { ...current, status: 'closed', closedAt: '2026-11-20T10:00:00Z' };
      return json(200, current);
    }
    if (/^\/v1\/admin\/leagues\/[^/]+$/.test(call.path) && call.method === 'GET') return json(200, { league: current, members });
    return apiError(404, 'not_found');
  });
}

const OWNER = member({ userId: 10, name: 'Hana', role: 'owner' });
const DAWIT = member({ userId: 20, name: 'Dawit' });
const NAMELESS = member({ userId: 21, name: null });

describe('<LeaguesPage>', () => {
  it('lists leagues with owner, size and status, linking to the detail page', async () => {
    serve(league(), [OWNER, DAWIT]);
    render('/leagues');

    const rows = within(await table(/^leagues$/i)).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('link', { name: 'Office Crew' })).toHaveAttribute('href', '/leagues/ab12cd');
    expect(within(rows[0]).getByText('Hana (User #10)')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Open')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    mockFetch(() => json(200, { leagues: [] }));
    render('/leagues');
    await table(/^leagues$/i);
    expect(screen.getByText(/nobody has made a league yet/i)).toBeInTheDocument();
  });

  it("says so when the server doesn't have leagues yet", async () => {
    mockFetch(() => apiError(404, 'not_found', 'not found'));
    render('/leagues');
    expect(await screen.findByText(/leagues isn't available on this server yet/i)).toBeInTheDocument();
  });
});

describe('<LeagueDetailPage>', () => {
  it('shows the members, naming nameless players by id', async () => {
    serve(league(), [OWNER, DAWIT, NAMELESS]);
    render('/leagues/ab12cd');

    const rows = within(await table(/^members$/i)).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Owner')).toBeInTheDocument();
    expect(within(rows[2]).getByText('User #21')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Office Crew' })).toBeInTheDocument();
  });

  it('removes a member only with a reason, and never offers to remove the owner', async () => {
    const mock = serve(league(), [OWNER, DAWIT]);
    const user = userEvent.setup();
    render('/leagues/ab12cd');
    await table(/^members$/i);

    expect(screen.queryByRole('button', { name: /remove hana/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /remove dawit/i }));
    const dialog = await screen.findByRole('dialog', { name: /remove this member/i });
    const confirm = within(dialog).getByRole('button', { name: /^remove member$/i });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/why/i), 'Abusive name');
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = mock.calls.find((c) => c.method === 'POST');
    expect(post?.path).toBe('/v1/admin/leagues/ab12cd/members/20/remove');
    expect(post?.body).toEqual({ note: 'Abusive name' });
    await waitFor(() => expect(within(screen.getByRole('table', { name: /^members$/i })).queryByText('Dawit (User #20)')).not.toBeInTheDocument());
  });

  it('closes a league with a reason and then offers no more actions', async () => {
    const mock = serve(league(), [OWNER, DAWIT]);
    const user = userEvent.setup();
    render('/leagues/ab12cd');
    await table(/^members$/i);

    await user.click(screen.getByRole('button', { name: /^close league$/i }));
    const dialog = await screen.findByRole('dialog', { name: /close this league/i });
    await user.type(within(dialog).getByLabelText(/why/i), 'Hateful content');
    await user.click(within(dialog).getByRole('button', { name: /^close league$/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mock.calls.find((c) => c.path.endsWith('/close'))?.body).toEqual({ note: 'Hateful content' });
    expect(await screen.findByText(/this league was closed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^close league$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove dawit/i })).not.toBeInTheDocument();
  });

  it('gives editors a read-only view', async () => {
    serve(league(), [OWNER, DAWIT]);
    render('/leagues/ab12cd', 'editor');
    await table(/^members$/i);
    expect(screen.queryByRole('button', { name: /close league/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove dawit/i })).not.toBeInTheDocument();
  });

  it('says when the league does not exist', async () => {
    mockFetch(() => apiError(404, 'league_not_found', ''));
    render('/leagues/zzzz');
    expect(await screen.findByText(/that league doesn't exist/i)).toBeInTheDocument();
  });
});
