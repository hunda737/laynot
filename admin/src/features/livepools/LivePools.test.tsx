import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LivePool, Role } from '@/api/types';
import { CATEGORIES, makeQuestion } from '@/test/fixtures';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { RoomSettingsPanel } from '../live/RoomSettingsPanel';
import { QuestionsPage } from '../questions/QuestionsPage';
import { LivePoolPage } from './LivePoolPage';
import { LivePoolsPage } from './LivePoolsPage';

const pool = (over: Partial<LivePool> = {}): LivePool => ({
  id: 3,
  name: 'Finals night',
  active: false,
  questions: 8,
  usable: 8,
  levels: { easy: 4, medium: 4, hard: 0 },
  ...over,
});

const BANK = [makeQuestion({ id: 'gen-1', status: 'published' }), makeQuestion({ id: 'gen-2', status: 'draft' })].map((q) => ({
  ...q,
  openReports: 0,
  livePools: [] as { id: number; name: string }[],
}));

function setup(route: string, role: Role = 'editor') {
  const api = mockFetch((call) => {
    if (call.path === '/v1/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/live-pools') return json(200, { pools: [pool(), pool({ id: 4, name: 'Tiny', active: true, usable: 2, questions: 3 })] });
    if (call.path === '/v1/admin/live-pools/3') return json(200, pool());
    if (call.path === '/v1/admin/live-pools/3/activate') return json(200, pool({ active: true }));
    if (call.path === '/v1/admin/live-pools/3/questions') {
      if (call.method === 'GET') return json(200, { questions: [{ ...BANK[0], livePools: [{ id: 3, name: 'Finals night' }] }], total: 1, page: 1 });
      return json(200, {
        done: ['gen-1'],
        failed: [{ id: 'gen-2', code: 'not_published', message: 'only published questions can go in a live pool' }],
        hides: [{ id: 'gen', name: { en: 'General', am: 'አጠቃላይ' }, servable: 29 }],
      });
    }
    if (call.path === '/v1/admin/questions') return json(200, { questions: BANK, total: 2, page: 1 });
    if (call.path === '/v1/admin/live-rooms/settings') {
      const body = call.method === 'PUT' ? (call.body as object) : {};
      return json(200, { creators: 'admins', maxPlayers: 20, minPlayers: 2, maxAllowed: 20, ...body });
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  });
  renderRoutes({
    route,
    user: makeUser({ role }),
    routes: [
      { path: '/live-pools', element: <LivePoolsPage /> },
      { path: '/live-pools/:id', element: <LivePoolPage /> },
      { path: '/questions', element: <QuestionsPage /> },
      { path: '/settings', element: <RoomSettingsPanel /> },
    ],
  });
  const sent = (path: string, method = 'POST') => api.calls.filter((c) => c.path === path && c.method === method).map((c) => c.body);
  return { user: userEvent.setup(), sent };
}

describe('live question pools', () => {
  it('lists the pools with the active one and what each is short of', async () => {
    setup('/live-pools');
    const finals = (await screen.findByRole('link', { name: 'Finals night' })).closest('tr');
    expect(finals).toHaveTextContent('8 of 8');
    expect(finals).toHaveTextContent('Fewer than 2 hard questions');
    const tiny = screen.getByRole('link', { name: 'Tiny' }).closest('tr');
    expect(tiny).toHaveTextContent('Active');
    expect(tiny).toHaveTextContent('Fewer than 7 usable questions');
  });

  it('asks before making a pool active', async () => {
    const { user, sent } = setup('/live-pools/3');
    await user.click(await screen.findByRole('button', { name: 'Make active' }));
    expect(sent('/v1/admin/live-pools/3/activate')).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Make active' }));
    await waitFor(() => expect(sent('/v1/admin/live-pools/3/activate')).toHaveLength(1));
  });

  it('checks a selection before adding it, showing refusals and the category it hides', async () => {
    const { user, sent } = setup('/questions');
    await user.click(await screen.findByRole('checkbox', { name: 'Select all on this page' }));
    await user.click(screen.getByRole('button', { name: 'Add to live pool' }));
    const dialog = screen.getByRole('dialog');
    await user.selectOptions(await within(dialog).findByRole('combobox', { name: 'Pool' }), '3');
    expect(await within(dialog).findByText(/General would have 29/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('gen-2: only published questions can go in a live pool');
    expect(sent('/v1/admin/live-pools/3/questions')).toEqual([{ ids: ['gen-1', 'gen-2'], dryRun: true }]);

    await user.click(within(dialog).getByRole('button', { name: 'Add 1 question' }));
    expect(await screen.findByText('1 question added to the pool')).toBeInTheDocument();
    expect(sent('/v1/admin/live-pools/3/questions').at(-1)).toEqual({ ids: ['gen-1', 'gen-2'], dryRun: false });
  });
});

describe('live room settings', () => {
  it('lets an admin open rooms to every player', async () => {
    const { user, sent } = setup('/settings', 'admin');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Who can create rooms' }), 'everyone');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('/v1/admin/live-rooms/settings', 'PUT')).toEqual([{ creators: 'everyone', maxPlayers: 20 }]));
  });

  it('only shows them to an editor', async () => {
    setup('/settings', 'editor');
    expect(await screen.findByText(/Only admins can create rooms/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});
