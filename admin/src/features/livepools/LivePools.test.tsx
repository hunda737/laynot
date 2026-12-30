import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LivePool, Role } from '@/api/types';
import { CATEGORIES, makeQuestion } from '@/test/fixtures';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { RoomSettingsPanel } from '../live/RoomSettingsPanel';
import { QuestionEditor } from '../questions/QuestionEditor';
import { QuestionsPage } from '../questions/QuestionsPage';
import { LivePoolPage } from './LivePoolPage';
import { LivePoolsPage } from './LivePoolsPage';

const PER_GAME = 7;

const pool = (over: Partial<LivePool> = {}): LivePool => ({
  id: 3,
  name: 'Finals night',
  active: false,
  questions: 8,
  usable: 8,
  paused: 0,
  levels: { easy: 4, medium: 4, hard: 0 },
  total: 8,
  left: 3,
  ...over,
});

const BANK = [makeQuestion({ id: 'gen-1', status: 'published' }), makeQuestion({ id: 'gen-2', status: 'draft' })].map((q) => ({
  ...q,
  openReports: 0,
  livePools: [] as { id: number; name: string }[],
}));

function setup(route: string, role: Role = 'editor') {
  const api = mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/live-pools') return json(200, { pools: [pool(), pool({ id: 4, name: 'Tiny', active: true, usable: 2, questions: 3 })] });
    if (call.path === '/v1/admin/live-pools/3') return json(200, pool());
    if (call.path === '/v1/admin/live-pools/3/activate') return json(200, pool({ active: true }));
    if (call.path === '/v1/admin/live-pools/3/reset') return json(200, pool({ left: 8 }));
    if (call.path === '/v1/admin/live-pools/3/questions') {
      if (call.method === 'GET') return json(200, { questions: [{ ...BANK[0], livePools: [{ id: 3, name: 'Finals night' }] }], total: 1, page: 1 });
      return json(200, {
        done: ['gen-1'],
        failed: [{ id: 'gen-2', code: 'not_published', message: 'only published questions can go in a live pool' }],
        hides: [{ id: 'gen', name: { en: 'General', am: 'አጠቃላይ' }, servable: 29 }],
      });
    }
    if (call.path === '/v1/admin/questions' && call.method === 'POST') return json(201, makeQuestion({ id: 'gen-9', status: 'draft' }));
    if (call.path === '/v1/admin/questions/import') return json(200, { rows: 2, created: 2, dryRun: false, errors: [] });
    if (call.path === '/v1/admin/questions/bulk') return json(200, { done: ['gen-1'], failed: [] });
    if (call.path === '/v1/admin/questions') return json(200, { questions: BANK, total: 2, page: 1 });
    if (call.path === '/v1/admin/live-rooms/settings') {
      const body = call.method === 'PUT' ? (call.body as object) : {};
      return json(200, { creators: 'admins', maxPlayers: 20, minPlayers: 2, maxAllowed: 20, questions: PER_GAME, minQuestions: 3, maxQuestions: 20, ...body });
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
      { path: '/questions/new', element: <QuestionEditor /> },
      { path: '/questions/:id', element: <p>Question page</p> },
      { path: '/settings', element: <RoomSettingsPanel /> },
    ],
  });
  const sent = (path: string, method = 'POST') => api.calls.filter((c) => c.path === path && c.method === method).map((c) => c.body);
  return { user: userEvent.setup(), sent, calls: api.calls };
}

describe('live question pools', () => {
  it('lists the pools with the active one and what each is short of', async () => {
    setup('/live-pools');
    const finals = (await screen.findByRole('link', { name: 'Finals night' })).closest('tr');
    expect(finals).toHaveTextContent('8 of 8');
    expect(finals).toHaveTextContent('3 of 8 left');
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

  it('lets an admin reset a pool, after asking', async () => {
    const { user, sent } = setup('/live-pools/3', 'admin');
    expect(await screen.findByText('3 of 8 left to play')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(sent('/v1/admin/live-pools/3/reset')).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset pool' }));
    await waitFor(() => expect(sent('/v1/admin/live-pools/3/reset')).toHaveLength(1));
  });

  it('shows an editor what is left, without the reset', async () => {
    setup('/live-pools/3');
    expect(await screen.findByText('3 of 8 left to play')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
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

describe('questions written for a pool', () => {
  it('writes a new question straight into the pool it was started from', async () => {
    const { user, sent } = setup('/live-pools/3');
    await user.click(await screen.findByRole('button', { name: 'New question' }));
    expect(await screen.findByRole('combobox', { name: /Where it is used/ })).toHaveValue('3');
    expect(screen.getByRole('switch', { name: /Reserve for the Daily Challenge/ })).toBeDisabled();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Category' }), CATEGORIES[0].id);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Difficulty' }), 'easy');
    for (const [i, box] of screen.getAllByRole('textbox', { name: /English|አማርኛ/ }).entries()) {
      await user.click(box);
      await user.paste(`Text ${i}`);
    }
    await user.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(sent('/v1/admin/questions')).toHaveLength(1));
    expect(sent('/v1/admin/questions')[0]).toMatchObject({ livePool: 3, daily: false });
  });

  it('does not fall back to a general question when the pool is gone', async () => {
    setup('/questions/new?pool=99');
    expect(await screen.findByText('That live pool no longer exists')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create draft' })).not.toBeInTheDocument();
  });

  it('imports a CSV into the pool, checked for that pool first', async () => {
    const { user, calls } = setup('/live-pools/3');
    await user.click(await screen.findByRole('button', { name: 'Import CSV' }));
    await user.upload(screen.getByLabelText('CSV file'), new File(['a,b'], 'q.csv', { type: 'text/csv' }));
    await user.click(await screen.findByRole('button', { name: 'Import 2 questions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const imports = calls.filter((c) => c.path === '/v1/admin/questions/import');
    expect(imports.map((c) => [c.url.searchParams.get('livePool'), c.url.searchParams.get('dryRun')])).toEqual([['3', 'true'], ['3', null]]);
  });

  it('publishes and removes from the pool page', async () => {
    const { user, sent } = setup('/live-pools/3', 'admin');
    await user.click(await screen.findByRole('checkbox', { name: 'Select gen-1' }));
    expect(screen.getByRole('button', { name: 'Remove from pool' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to live pool' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retire (1)' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retire' }));
    await waitFor(() => expect(sent('/v1/admin/questions/bulk')).toEqual([{ ids: ['gen-1'], action: 'retire' }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove from pool' })).not.toBeInTheDocument());
  });
});

describe('live room settings', () => {
  it('lets an admin open rooms to every player', async () => {
    const { user, sent } = setup('/settings', 'admin');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Who can create rooms' }), 'everyone');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('/v1/admin/live-rooms/settings', 'PUT')).toEqual([{ creators: 'everyone', maxPlayers: 20, questions: 7 }]));
  });

  it('sets how many questions a game has, within the range', async () => {
    const { user, sent } = setup('/settings', 'admin');
    const box = await screen.findByRole('spinbutton', { name: 'Questions per game' });
    expect(box).toHaveValue(7);
    await user.clear(box);
    await user.type(box, '21');
    expect(screen.getByText('Between 3 and 20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.clear(box);
    await user.type(box, '10');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent('/v1/admin/live-rooms/settings', 'PUT')).toEqual([{ creators: 'admins', maxPlayers: 20, questions: 10 }]));
  });

  it('only shows them to an editor', async () => {
    setup('/settings', 'editor');
    expect(await screen.findByText(/Only admins can create rooms/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});
