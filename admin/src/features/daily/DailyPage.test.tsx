import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Candidate, DayStatus, DayView, DayWarning, Difficulty, ScheduleDay } from '@/api/types';
import { addDays, todayEAT } from '@/lib/eat';
import { CATEGORIES, makeQuestion } from '@/test/fixtures';
import type { RecordedCall } from '@/test/helpers';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { DailyPage } from './DailyPage';

const routes = [
  { path: '/daily', element: <DailyPage /> },
  { path: '/questions/:id', element: <div>question page</div> },
];

const T0 = todayEAT();
const T1 = addDays(T0, 1);
const T2 = addDays(T0, 2);
const T3 = addDays(T0, 3);

const LEVELS: Difficulty[] = ['easy', 'easy', 'easy', 'easy', 'medium', 'medium', 'medium', 'medium', 'hard', 'hard'];

/** The daily reserve: 14 published, reserved questions. */
const POOL = Array.from({ length: 14 }, (_, i) =>
  makeQuestion({
    id: `q-${i}`,
    difficulty: i < 10 ? LEVELS[i] : 'easy',
    text: { en: `Question number ${i}?`, am: `ጥያቄ ${i}` },
    status: 'published',
    daily: true,
  }),
);
const byId = new Map(POOL.map((q) => [q.id, q]));
const pooled = (id: string) => {
  const q = byId.get(id);
  if (!q) throw new Error(`no ${id} in the test pool`);
  return q;
};

/** The panel for the day on show; the week list repeats "N of M picked", so scope to this. */
const panel = (day: string) => screen.findByRole('region', { name: `Day ${day}` });

interface DayState {
  status: DayStatus;
  ids: string[];
  frozen?: boolean;
  attempts?: number;
  warnings?: DayWarning[];
}

interface Setup {
  target?: number;
  days?: Record<string, DayState>;
  /** Answers a PUT/POST that writes. Return nothing to use the fake server's own behaviour. */
  onWrite?: (call: RecordedCall) => Response | undefined;
  candidates?: Partial<{ pending: number; released: string[] }>;
}

function server({ target = 10, days = {}, onWrite, candidates = {} }: Setup = {}) {
  const state: { target: number; days: Record<string, DayState> } = { target, days: { ...days } };
  const mix = () => [
    { level: 'easy' as const, count: Math.round(0.4 * state.target) },
    { level: 'medium' as const, count: state.target - Math.round(0.4 * state.target) - Math.round(0.2 * state.target) },
    { level: 'hard' as const, count: Math.round(0.2 * state.target) },
  ];
  const view = (day: string): DayView => {
    const d = state.days[day] ?? { status: 'empty' as const, ids: [] };
    return {
      day,
      number: 30,
      status: d.status,
      frozen: !!d.frozen,
      attempts: d.attempts ?? 0,
      target: state.target,
      mix: mix(),
      warnings: d.warnings ?? [],
      builtAt: null,
      approvedBy: d.status === 'approved' ? 1 : null,
      approvedAt: null,
      items: d.ids.map((id) => ({ level: pooled(id).difficulty, question: pooled(id) })),
    };
  };
  const row = (day: string): ScheduleDay => {
    const d = state.days[day] ?? { status: 'empty' as const, ids: [] };
    return {
      day,
      number: 30,
      status: d.status,
      playable: d.status === 'approved',
      frozen: !!d.frozen,
      attempts: d.attempts ?? 0,
      count: d.ids.length,
      target: state.target,
      warnings: d.warnings ?? [],
    };
  };

  const api = mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/settings') {
      if (call.method === 'PUT') {
        const n = (call.body as { dailyCount: number }).dailyCount;
        state.target = n;
        return json(200, { dailyCount: n, minDailyCount: 1, maxDailyCount: 20 });
      }
      return json(200, { dailyCount: state.target, minDailyCount: 1, maxDailyCount: 20 });
    }
    if (call.path === '/v1/admin/daily' && call.method === 'GET') {
      return json(200, { days: [T0, T1, T2, T3].map(row) });
    }
    if (call.path === '/v1/admin/daily/autofill') {
      const custom = onWrite?.(call);
      if (custom) return custom;
      for (const day of [T0, T1, T2, T3]) {
        const d = state.days[day] ?? { status: 'empty' as const, ids: [] };
        if (d.frozen || d.status === 'approved') continue;
        state.days[day] = { ...d, status: 'draft', ids: POOL.slice(0, state.target).map((q) => q.id) };
      }
      return json(200, { days: [T0, T1, T2, T3].map(row) });
    }
    const m = /^\/v1\/admin\/daily\/(\d{4}-\d{2}-\d{2})(\/\w+)?$/.exec(call.path);
    if (!m) return apiError(404, 'not_found');
    const [, day, sub] = m;
    if (call.method === 'GET' && !sub) return json(200, view(day));
    if (sub === '/candidates') {
      const taken = new Set(state.days[day]?.ids ?? []);
      const level = call.url.searchParams.get('level');
      const q = call.url.searchParams.get('q');
      const list = POOL.filter((x) => !taken.has(x.id))
        .filter((x) => !level || x.difficulty === level)
        .filter((x) => !q || x.id === q || x.text.en.toLowerCase().includes(q.toLowerCase()))
        .map<Candidate>((x) => ({ ...x, released: !!candidates.released?.includes(x.id), playersSeen: candidates.released?.includes(x.id) ? 40 : 0 }));
      return json(200, { questions: list, total: list.length, page: 1, counts: { easy: 6, medium: 4, hard: 2 }, pending: candidates.pending ?? 0 });
    }
    const custom = onWrite?.(call);
    if (custom) return custom;
    const d = state.days[day] ?? { status: 'empty' as const, ids: [] };
    if (call.method === 'PUT') {
      const ids = (call.body as { questionIds: string[] }).questionIds;
      state.days[day] = ids.length === 0 ? { status: 'empty', ids: [] } : { ...d, status: 'draft', ids };
    } else if (sub === '/approve') {
      state.days[day] = { ...d, status: 'approved' };
    } else if (sub === '/autofill') {
      state.days[day] = { ...d, status: 'draft', ids: POOL.slice(0, state.target).map((x) => x.id) };
    }
    return json(200, view(day));
  });
  return { api, state, writes: (method: string) => api.calls.filter((c) => c.method === method && c.path.startsWith('/v1/admin/daily')) };
}

const editor = makeUser({ role: 'editor' });
const admin = makeUser({ role: 'admin' });
const open = (day: string, user = editor) => renderRoutes({ route: `/daily?day=${day}`, routes, user });

describe('<DailyPage>', () => {
  it('shows the week with how much is picked, and warns when players would see unavailable', async () => {
    server({
      days: {
        [T0]: { status: 'empty', ids: [] },
        [T1]: { status: 'draft', ids: POOL.slice(0, 3).map((q) => q.id), warnings: [{ code: 'size', message: 'the set has 3 questions, it should have 10' }] },
        [T2]: { status: 'approved', ids: POOL.slice(0, 10).map((q) => q.id) },
      },
    });
    open(T2);

    const week = await screen.findByRole('complementary', { name: 'Schedule' });
    expect(await within(week).findAllByText(/\s0 of 10 picked/)).toHaveLength(2); // today and the 4th day ("10 of 10" doesn't count)
    expect(within(week).getByText(/3 of 10 picked/)).toBeInTheDocument();
    expect(within(week).getByText(/10 of 10 picked/)).toBeInTheDocument();
    expect(within(week).getByText('Approved')).toBeInTheDocument();
    expect(within(week).getByText('Draft')).toBeInTheDocument();
    // Today and tomorrow aren't approved, so players would see "unavailable".
    expect(within(week).getAllByText(/Players see “unavailable”/)).toHaveLength(2);
    expect(within(week).getByText('1 warning')).toBeInTheDocument();
  });

  it('starts empty: nothing is picked for the editor', async () => {
    const s = server();
    open(T1);

    expect(await screen.findByText('Nothing picked for this day yet')).toBeInTheDocument();
    expect(within(await panel(T1)).getByText(/0 of 10 picked/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    // Opening the page fills nothing in.
    expect(s.writes('POST')).toHaveLength(0);
    expect(s.writes('PUT')).toHaveLength(0);
  });

  it('adds questions from the picker after the ones already picked', async () => {
    const s = server({ days: { [T1]: { status: 'draft', ids: ['q-0', 'q-1'] } } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Add questions…' }));
    const dialog = await screen.findByRole('dialog', { name: /add questions to this day/i });
    expect(await within(dialog).findByText(/You can add 8 more to this day/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Available: 6 easy, 4 medium, 2 hard/)).toBeInTheDocument();

    await user.click(await within(dialog).findByRole('checkbox', { name: 'Select q-4' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Select q-9' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add 2 questions' }));

    await waitFor(() => expect(s.writes('PUT')).toHaveLength(1));
    expect(s.writes('PUT')[0].body).toEqual({ questionIds: ['q-0', 'q-1', 'q-4', 'q-9'] });
    expect(await within(await panel(T1)).findByText(/4 of 10 picked/)).toBeInTheDocument();
  });

  it('narrows the picker by level and search, and flags reserved questions that are already in category play', async () => {
    const s = server({ candidates: { released: ['q-9'], pending: 3 } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Add questions…' }));
    const dialog = await screen.findByRole('dialog', { name: /add questions to this day/i });
    expect(await within(dialog).findByText(/3 more questions are reserved for the Daily Challenge but not published yet/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/In category play · 40 seen/)).toBeInTheDocument();

    await user.selectOptions(within(dialog).getByLabelText('Level'), 'hard');
    await waitFor(() => expect(s.api.calls.some((c) => c.path.endsWith('/candidates') && c.url.searchParams.get('level') === 'hard')).toBe(true));
    await user.type(within(dialog).getByLabelText('Search'), 'number 8');
    await waitFor(() => expect(s.api.calls.some((c) => c.url.searchParams.get('q') === 'number 8')).toBe(true), { timeout: 3000 });
  });

  it("stops offering more than the day has room for", async () => {
    server({ days: { [T1]: { status: 'draft', ids: POOL.slice(0, 9).map((q) => q.id) } } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Add questions…' }));
    const dialog = await screen.findByRole('dialog', { name: /add questions to this day/i });
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Select q-10' }));
    // One place was left and it is taken, so the others can't be ticked.
    expect(within(dialog).getByRole('checkbox', { name: 'Select q-11' })).toBeDisabled();
    expect(within(dialog).getByRole('checkbox', { name: 'Select q-10' })).toBeEnabled();
  });

  it('shows a refusal from the server instead of pretending the pick worked', async () => {
    server({ onWrite: (c) => (c.method === 'PUT' ? apiError(409, 'already_scheduled', 'q-4 is already in the set for 2026-11-30') : undefined) });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Add questions…' }));
    const dialog = await screen.findByRole('dialog', { name: /add questions to this day/i });
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Select q-4' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 question' }));
    expect(await screen.findByText(/already in the set for 2026-11-30/)).toBeInTheDocument();
  });

  it('removes and reorders questions, saving each change with the new order', async () => {
    const s = server({ days: { [T1]: { status: 'draft', ids: ['q-0', 'q-1', 'q-2'] } } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Move q-0 down' }));
    await waitFor(() => expect(s.writes('PUT')).toHaveLength(1));
    expect(s.writes('PUT')[0].body).toEqual({ questionIds: ['q-1', 'q-0', 'q-2'] });

    expect(await screen.findByRole('button', { name: 'Move q-1 up' })).toBeDisabled(); // first now
    await user.click(screen.getByRole('button', { name: 'Remove q-2' }));
    await waitFor(() => expect(s.writes('PUT')).toHaveLength(2));
    expect(s.writes('PUT')[1].body).toEqual({ questionIds: ['q-1', 'q-0'] });
  });

  it('shows the mix against what the day aims for', async () => {
    server({ days: { [T1]: { status: 'draft', ids: ['q-0', 'q-1', 'q-4', 'q-8'] } } });
    open(T1);
    const mix = await screen.findByRole('list', { name: 'Mix' });
    expect(within(mix).getByText('easy 2/4')).toBeInTheDocument();
    expect(within(mix).getByText('medium 1/4')).toBeInTheDocument();
    expect(within(mix).getByText('hard 1/2')).toBeInTheDocument();
  });

  it('can only approve a full day', async () => {
    const s = server({ days: { [T1]: { status: 'draft', ids: POOL.slice(0, 9).map((q) => q.id) } } });
    const user = userEvent.setup();
    const { unmount } = open(T1);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeDisabled();
    unmount();

    s.state.days[T1] = { status: 'draft', ids: POOL.slice(0, 10).map((q) => q.id) };
    open(T1);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toBeEnabled();
    await user.click(approve);
    await waitFor(() => expect(s.writes('POST').some((c) => c.path === `/v1/admin/daily/${T1}/approve`)).toBe(true));
    expect(await screen.findByText(/Approved\. Changing it sends it back to draft/)).toBeInTheDocument();
  });

  it('does not let a played day be changed', async () => {
    server({ days: { [T0]: { status: 'approved', ids: POOL.slice(0, 10).map((q) => q.id), frozen: true, attempts: 12 } } });
    open(T0);

    expect(await screen.findByText(/Players have started this day, so it can no longer change/)).toBeInTheDocument();
    expect(screen.getByText(/12 players have started it/)).toBeInTheDocument();
    for (const name of ['Add questions…', 'Approve', 'Clear day', 'Auto-fill empty places']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /^Remove q-/ })).not.toBeInTheDocument();
  });

  it('asks before clearing a day', async () => {
    const s = server({ days: { [T1]: { status: 'draft', ids: ['q-0', 'q-1'] } } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Clear day' }));
    const dialog = await screen.findByRole('dialog', { name: /clear this day/i });
    expect(s.writes('PUT')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Clear day' }));
    await waitFor(() => expect(s.writes('PUT')).toHaveLength(1));
    expect(s.writes('PUT')[0].body).toEqual({ questionIds: [] });
  });
});

describe('<DailyPage> auto-fill (optional)', () => {
  it('fills the empty places of a day only after the editor confirms, and leaves it a draft', async () => {
    const s = server({ days: { [T1]: { status: 'draft', ids: ['q-5'] } } });
    const user = userEvent.setup();
    open(T1);

    await user.click(await screen.findByRole('button', { name: 'Auto-fill empty places' }));
    const dialog = await screen.findByRole('dialog', { name: /auto-fill the empty places/i });
    expect(dialog).toHaveTextContent(/you still review it and approve it/i);
    expect(s.writes('POST').some((c) => c.path.endsWith('/autofill'))).toBe(false); // nothing until they confirm

    await user.click(within(dialog).getByRole('button', { name: 'Auto-fill' }));
    await waitFor(() => expect(s.writes('POST').some((c) => c.path === `/v1/admin/daily/${T1}/autofill`)).toBe(true));
    expect(await within(await panel(T1)).findByText(/10 of 10 picked/)).toBeInTheDocument();
    // It still needs approving.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Auto-fill empty places' })).not.toBeInTheDocument(); // full
  });

  it('fills the open days of the week after a confirmation that says nothing is approved', async () => {
    const s = server({ days: { [T1]: { status: 'approved', ids: POOL.slice(0, 10).map((q) => q.id) } } });
    const user = userEvent.setup();
    open(T2);

    await user.click(await screen.findByRole('button', { name: 'Auto-fill the week' }));
    const dialog = await screen.findByRole('dialog', { name: /auto-fill the week/i });
    expect(dialog).toHaveTextContent(/nothing is approved/i);
    expect(s.api.calls.some((c) => c.path === '/v1/admin/daily/autofill')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Auto-fill the week' }));
    await waitFor(() => expect(s.api.calls.some((c) => c.method === 'POST' && c.path === '/v1/admin/daily/autofill')).toBe(true));
    // The approved day was left as it was.
    expect(s.state.days[T1].status).toBe('approved');
    expect(s.state.days[T2].status).toBe('draft');
  });

  it('is not offered on an approved day', async () => {
    server({ days: { [T1]: { status: 'approved', ids: POOL.slice(0, 10).map((q) => q.id) } } });
    open(T1);
    expect(await screen.findByText(/Approved\. Changing it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Auto-fill empty places' })).not.toBeInTheDocument();
  });
});

describe('<DailyPage> questions per day', () => {
  it('lets an admin change it', async () => {
    const s = server();
    const user = userEvent.setup();
    open(T1, admin);

    const input = await screen.findByLabelText('Questions per day');
    expect(input).toHaveValue(10);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled(); // nothing changed
    await user.clear(input);
    await user.type(input, '8');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(s.api.calls.some((c) => c.method === 'PUT' && c.path === '/v1/admin/settings')).toBe(true));
    expect(s.api.calls.find((c) => c.method === 'PUT' && c.path === '/v1/admin/settings')?.body).toEqual({ dailyCount: 8 });
    expect((await screen.findAllByText(/0 of 8 picked/)).length).toBeGreaterThan(0);
  });

  it('refuses a number outside the range before asking the server', async () => {
    const s = server();
    const user = userEvent.setup();
    open(T1, admin);
    const input = await screen.findByLabelText('Questions per day');
    await user.clear(input);
    await user.type(input, '25');
    expect(await screen.findByText('Between 1 and 20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(s.api.calls.some((c) => c.method === 'PUT' && c.path === '/v1/admin/settings')).toBe(false);
  });

  it('shows it to editors without a way to change it', async () => {
    server({ target: 8 });
    open(T1, editor);
    expect(await screen.findByText(/An admin can change that/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Questions per day')).not.toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
  });
});
