import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSummary, Role } from '@/api/types';
import { Layout } from '@/app/Layout';
import { addDays, todayEAT } from '@/lib/eat';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { DashboardPage } from './DashboardPage';

afterEach(() => vi.unstubAllGlobals());

const today = todayEAT();
const summary = (over: Partial<DashboardSummary> = {}): DashboardSummary => ({
  players: { total: 1240, newToday: 18, activeToday: 305 },
  todo: { inReview: 0, openReports: 0, prizesClaimed: 0 },
  daily: Array.from({ length: 7 }, (_, i) => ({ day: addDays(today, i - 6), finished: i * 10 })),
  ...over,
});
const days = (status: 'approved' | 'none') =>
  Array.from({ length: 7 }, (_, i) => ({
    day: addDays(today, i), number: i + 1, status, playable: status === 'approved', frozen: false, attempts: 0, count: status === 'approved' ? 10 : 0, target: 10, warnings: [],
  }));

function setup({ role = 'editor', sum = summary(), status = 'approved', usable = 40, fail = '' }: { role?: Role; sum?: DashboardSummary; status?: 'approved' | 'none'; usable?: number; fail?: string } = {}) {
  mockFetch((call) => {
    if (call.path === fail) return apiError(500, 'internal');
    switch (call.path) {
      case '/v1/admin/dashboard':
        return json(200, sum);
      case '/v1/admin/daily':
        return json(200, { days: days(status) });
      case '/v1/admin/rooms':
        return json(200, { rooms: [{ players: 12 }, { players: 5 }] });
      case '/v1/admin/live-pools':
        return json(200, { pools: [{ id: 3, name: 'Football night', active: true, questions: usable, usable, levels: { easy: usable, medium: usable, hard: usable } }] });
      default:
        return apiError(404, 'not_found');
    }
  });
  renderRoutes({ route: '/dashboard', user: makeUser({ role }), routes: [{ element: <Layout />, children: [{ path: '/dashboard', element: <DashboardPage /> }] }] });
}
const attention = () => within(screen.getByRole('region', { name: 'Needs attention' }));

describe('<DashboardPage>', () => {
  it('shows the numbers, the week and the open rooms', async () => {
    setup();
    expect(await screen.findByText('1,240')).toBeInTheDocument();
    expect(screen.getByText('305')).toBeInTheDocument();
    expect(await attention().findByText('Nothing is waiting for you.')).toBeInTheDocument();
    expect(screen.getByText(/rooms, 17 players in them/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Football night' })).toHaveAttribute('href', '/live-pools/3');
    expect(screen.getAllByText('Approved')).toHaveLength(7);
  });

  it('lists what is waiting, with the unapproved Daily first', async () => {
    setup({ status: 'none', usable: 2, sum: summary({ todo: { inReview: 4, openReports: 1, prizesClaimed: 2 } }) });
    await attention().findByText('2 prizes to pay');
    await attention().findByText(/running short/);
    const links = attention().getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      "Today's Daily Challenge isn't approved",
      "Tomorrow's Daily Challenge isn't approved",
      '2 prizes to pay',
      '1 open question report',
      '4 questions to review',
      'The live question pool "Football night" is running short',
    ]);
    expect(links[0]).toHaveAttribute('href', `/daily?day=${today}`);
  });

  it("doesn't say all is well when a check failed", async () => {
    setup({ fail: '/v1/admin/daily' });
    expect(await attention().findByText(/list may be incomplete/)).toBeInTheDocument();
    expect(attention().queryByText('Nothing is waiting for you.')).not.toBeInTheDocument();
    expect(await screen.findByText('1,240')).toBeInTheDocument();
  });
});

describe('sidebar', () => {
  it('groups the pages, and hides admin pages from editors', async () => {
    setup();
    const nav = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(nav.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Questions', 'Games', 'Players', 'Promotion']);
    expect(within(nav.getByRole('list', { name: 'Games' })).getAllByRole('link').map((l) => l.textContent)).toEqual(['Daily Challenge', 'Live rooms', 'Live question pools', 'Duels']);
    expect(nav.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
    expect(nav.queryByRole('link', { name: 'Broadcasts' })).not.toBeInTheDocument();
    await screen.findByText('1,240');
  });

  it('shows admins every page', async () => {
    setup({ role: 'admin' });
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getAllByRole('link')).toHaveLength(17);
    await screen.findByText('1,240');
  });
});
