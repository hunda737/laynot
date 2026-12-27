import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WeekBoard, WeekEntry } from '@/api/types';
import { addDays, mondayOf, todayEAT } from '@/lib/eat';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { LeaderboardPage } from './LeaderboardPage';

const routes = [{ path: '/leaderboard', element: <LeaderboardPage /> }];
const PATH = '/v1/weekly/leaderboard';

const THIS_WEEK = mondayOf(todayEAT());
const LAST_WEEK = addDays(THIS_WEEK, -7);

const line = (rank: number, name: string, score: number, over: Partial<WeekEntry> = {}): WeekEntry => ({
  rank,
  name,
  score,
  correct: Math.floor(score / 10),
  totalMs: 92_000,
  daysPlayed: 4,
  ...over,
});

const board = (week: string, over: Partial<WeekBoard> = {}): WeekBoard => ({
  weekStart: week,
  weekEnd: addDays(week, 6),
  final: false,
  players: 4,
  top: [line(1, 'Chala', 500, { daysPlayed: 1, totalMs: 20_000 }), line(2, 'Bekele', 400), line(2, 'Fikir', 400), line(4, 'Ayele', 400, { daysPlayed: 7, totalMs: 3_725_000 })],
  me: null,
  ...over,
});

/** Answers the board endpoint with one board per requested week. */
function serve(make: (week: string) => WeekBoard) {
  return mockFetch((call) => (call.path === PATH ? json(200, make(call.url.searchParams.get('week') ?? '')) : json(404, { error: { code: 'not_found', message: 'no' } })));
}

/** The table shows placeholder rows while it loads, so wait for those to go before reading it. */
async function loaded() {
  await waitFor(() => expect(screen.queryAllByTestId('skeleton-row')).toHaveLength(0));
  return screen.getByRole('table', { name: /weekly leaderboard/i });
}

const render = (route = '/leaderboard') => renderRoutes({ route, routes, user: makeUser({ role: 'editor' }) });

describe('<LeaderboardPage>', () => {
  it('lists the ranked players, shares a rank on a tie, and says which days counted', async () => {
    serve((w) => board(w));
    render();

    const table = await loaded();
    const rows = within(table).getAllByRole('row').slice(1); // without the header
    expect(rows).toHaveLength(4);
    expect(within(rows[0]).getByText('Chala')).toBeInTheDocument();
    expect(within(rows[0]).getByText('500')).toBeInTheDocument();
    expect(within(rows[0]).getByText('20s')).toBeInTheDocument();

    // Bekele and Fikir are level, so both are second and Ayele is fourth.
    expect(within(rows[1]).getAllByRole('cell')[0]).toHaveTextContent('2');
    expect(within(rows[2]).getAllByRole('cell')[0]).toHaveTextContent('2');
    expect(within(rows[3]).getAllByRole('cell')[0]).toHaveTextContent('4');

    // Seven days played, but only the best five count. Four days played says nothing extra.
    expect(within(rows[3]).getByText('7')).toBeInTheDocument();
    expect(within(rows[3]).getByText(/best 5 count/i)).toBeInTheDocument();
    expect(within(rows[3]).getByText('1h 02m')).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/best 5 count/i)).not.toBeInTheDocument();
  });

  it("asks for this week to start with, and says it's still in progress", async () => {
    const mock = serve((w) => board(w));
    render();
    await loaded();
    expect(mock.calls[0].url.searchParams.get('week')).toBe(THIS_WEEK);
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.getByText('4 players')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'This week' })).toBeDisabled();
  });

  it('moves a week at a time and marks a finished week as final', async () => {
    const user = userEvent.setup();
    const mock = serve((w) => board(w, { final: w < THIS_WEEK }));
    render();
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(await screen.findByText('Final')).toBeInTheDocument();
    expect(mock.calls.at(-1)?.url.searchParams.get('week')).toBe(LAST_WEEK);
    expect(screen.getByRole('button', { name: 'Next week' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Next week' }));
    expect(await screen.findByText('In progress')).toBeInTheDocument();
    expect(mock.calls.at(-1)?.url.searchParams.get('week')).toBe(THIS_WEEK);
  });

  it('snaps a picked day to the Monday of its week', async () => {
    const mock = serve((w) => board(w, { final: true }));
    render();
    await loaded();

    // Five days before this Monday is a Wednesday of last week.
    fireEvent.change(screen.getByLabelText('Any day of the week'), { target: { value: addDays(THIS_WEEK, -5) } });
    await waitFor(() => expect(mock.calls.at(-1)?.url.searchParams.get('week')).toBe(LAST_WEEK));
    expect(screen.getByLabelText('Any day of the week')).toHaveValue(LAST_WEEK);
  });

  it('opens the week named in the address, whichever day of it', async () => {
    const mock = serve((w) => board(w, { final: true }));
    render(`/leaderboard?week=${addDays(LAST_WEEK, 3)}`); // a Thursday of last week
    await screen.findByText('Final');
    expect(mock.calls[0].url.searchParams.get('week')).toBe(LAST_WEEK);
  });

  it('falls back to this week for one that has not started', async () => {
    const mock = serve((w) => board(w));
    render(`/leaderboard?week=${addDays(THIS_WEEK, 14)}`);
    await loaded();
    expect(mock.calls[0].url.searchParams.get('week')).toBe(THIS_WEEK);
  });

  it('highlights the viewer when they have a line of their own', async () => {
    serve((w) => board(w, { top: [line(1, 'Chala', 500), line(2, 'Staff Member', 400, { me: true })], players: 2, me: line(2, 'Staff Member', 400, { me: true }) }));
    render();
    const row = await screen.findByRole('row', { name: /staff member/i });
    expect(within(row).getByText('You')).toBeInTheDocument();
    expect(row).toHaveClass('bg-indigo-50');
  });

  it('says how many players are not listed', async () => {
    serve((w) => board(w, { players: 73 }));
    render();
    expect(await screen.findByText(/showing the top 4 of 73 players/i)).toBeInTheDocument();
  });

  it('says so when nobody has played', async () => {
    serve((w) => board(w, { players: 0, top: [] }));
    render();
    expect(await screen.findByText('Nobody has finished a Daily Challenge this week')).toBeInTheDocument();
    expect(screen.getByText('0 players')).toBeInTheDocument();
  });

  it('shows the error and tries again', async () => {
    const user = userEvent.setup();
    let calls = 0;
    mockFetch((call) => {
      if (call.path !== PATH) return json(404, { error: { code: 'not_found', message: 'no' } });
      calls += 1;
      return calls === 1 ? apiError(500, 'server_error', 'The server fell over') : json(200, board(THIS_WEEK));
    });
    render();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the leaderboard");
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await loaded()).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('<LeaderboardPage> prize eligibility', () => {
  it('marks who meets the prize rules, and says "not yet" until the week is over', async () => {
    serve((w) =>
      board(w, {
        top: [line(1, 'Chala', 500, { prizeEligible: false }), line(2, 'Bekele', 400, { prizeEligible: true }), line(3, 'Ayele', 300)],
      }),
    );
    render();

    const table = await loaded();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(table).getByRole('columnheader', { name: /prize eligible/i })).toBeInTheDocument();
    expect(within(rows[0]).getByText('Not yet')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Eligible')).toBeInTheDocument();
    // A line with no verdict (a player's view of the board) shows a dash, not a guess.
    expect(within(rows[2]).getByText('—')).toBeInTheDocument();
  });

  it('calls it "Not eligible" once the week is final', async () => {
    serve((w) => board(w, { final: true, top: [line(1, 'Chala', 500, { prizeEligible: false })] }));
    render();

    const rows = within(await loaded()).getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Not eligible')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Not eligible')).toHaveAttribute('title', expect.stringMatching(/3 finished days/));
  });
});
