import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PrizeWeek } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import type { RecordedCall } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { event, prize, settledWeek, sponsor, WEEK } from './fixtures';
import { PrizeWeekPage } from './PrizeWeekPage';

const routes = [{ path: '/prizes/:week', element: <PrizeWeekPage /> }];
const render = (role: 'admin' | 'editor', route = `/prizes/${WEEK}`) => renderRoutes({ route, routes, user: makeUser({ role }) });

const WEEK_PATH = `/v1/admin/prizes/weeks/${WEEK}`;
const notFound = () => json(404, { error: { code: 'not_found', message: 'no' } });

/** Serves one week that later calls can change, and records what was sent. */
function serve(initial: PrizeWeek, extra: (call: RecordedCall, set: (w: PrizeWeek) => void) => Response | undefined = () => undefined) {
  let current = initial;
  return mockFetch((call) => {
    const handled = extra(call, (w) => (current = w));
    if (handled) return handled;
    if (call.method === 'GET' && call.path === WEEK_PATH) return json(200, current);
    if (call.method === 'GET' && call.path === '/v1/admin/sponsors') return json(200, { sponsors: [sponsor(), sponsor({ id: 2, name: 'Second Co' })] });
    return notFound();
  });
}

async function winners() {
  const table = await screen.findByRole('table', { name: /^winners$/i });
  await waitFor(() => expect(within(table).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return table;
}

describe('<PrizeWeekPage>', () => {
  it('shows the winners, the skipped players and why, and the history', async () => {
    serve(settledWeek({ events: [event(), event({ id: 2, action: 'claimed', actorId: 11, actorName: 'Ayele', createdAt: '2026-11-24T06:00:00Z' })] }));
    render('admin');

    const rows = within(await winners()).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('1st')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Ayele')).toBeInTheDocument();
    expect(within(rows[0]).getByText('3,000 Birr')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Ready to pay')).toBeInTheDocument();
    expect(within(rows[0]).getByText('+251911234567')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Waiting for the winner')).toBeInTheDocument();
    expect(within(rows[2]).getByText('750 Birr')).toBeInTheDocument();

    const skipped = within(screen.getByRole('table', { name: /skipped players/i })).getAllByRole('row').slice(1);
    expect(skipped).toHaveLength(3);
    expect(within(skipped[0]).getByText('Chala')).toBeInTheDocument();
    expect(within(skipped[0]).getByText('Fewer than 3 days played')).toBeInTheDocument();
    expect(within(skipped[1]).getByText('no name')).toBeInTheDocument();
    expect(within(skipped[1]).getByText('No display name')).toBeInTheDocument();
    // A player can be skipped for several reasons at once.
    expect(within(skipped[2]).getByText("Hasn't declared 18+")).toBeInTheDocument();
    expect(within(skipped[2]).getByText('Fewer than 3 days played')).toBeInTheDocument();

    const history = screen.getByRole('list', { name: /history/i });
    expect(within(history).getByText('Winners settled')).toBeInTheDocument();
    expect(within(history).getByText(/by the system/i)).toBeInTheDocument();
    expect(within(history).getByText('Winner gave a payout number')).toBeInTheDocument();
    expect(within(history).getByText(/by Ayele/)).toBeInTheDocument();
    expect(screen.getByText('Funded by The PS Market')).toBeInTheDocument();
  });

  it('shows an editor who has claimed, but never the payout number, and gives no money actions', async () => {
    serve(settledWeek({ winners: settledWeek().winners.map((w) => ({ ...w, claimPhone: null })) }));
    render('editor');

    const table = await winners();
    expect(within(table).getByText('Number given')).toBeInTheDocument();
    expect(screen.queryByText('+251911234567')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark .* paid/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /work out the winners again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /settle/i })).not.toBeInTheDocument();
  });

  it('marks a claimed prize paid with a note, and shows who paid', async () => {
    const mock = serve(settledWeek(), (call, set) => {
      if (call.method === 'POST' && call.path === '/v1/admin/prizes/1/paid') {
        const paid = prize({ id: 1, status: 'paid', claimed: true, claimPhone: '+251911234567', paidBy: 1, paidByName: 'Admin', paidAt: '2026-11-25T08:00:00Z', paidNote: 'Telebirr 8H2K9' });
        set(settledWeek({ winners: [paid, ...settledWeek().winners.slice(1)] }));
        return json(200, paid);
      }
      return undefined;
    });
    const user = userEvent.setup();
    render('admin');
    await winners();

    // Only a claimed prize can be paid: the others wait for their winner.
    expect(screen.getByRole('button', { name: /mark eshete paid/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /mark dawit paid/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /mark ayele paid/i }));
    const dialog = await screen.findByRole('dialog', { name: /mark this prize as paid/i });
    expect(within(dialog).getByText(/3,000 Birr to Ayele at \+251911234567/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/note/i), '  Telebirr 8H2K9 ');
    await user.click(within(dialog).getByRole('button', { name: /^mark paid$/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = mock.calls.find((c) => c.method === 'POST');
    expect(post?.path).toBe('/v1/admin/prizes/1/paid');
    expect(post?.body).toEqual({ note: 'Telebirr 8H2K9' });

    // The week reloads: the row says paid, by whom, and the button is gone.
    const first = within(await winners()).getAllByRole('row')[1];
    await waitFor(() => expect(within(first).getByText('Paid')).toBeInTheDocument());
    expect(within(first).getByText(/Admin/)).toBeInTheDocument();
    expect(within(first).getByText('Telebirr 8H2K9')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark ayele paid/i })).not.toBeInTheDocument();
    // Once anything is paid, the winners are final.
    expect(screen.queryByRole('button', { name: /work out the winners again/i })).not.toBeInTheDocument();
    expect(screen.getByText(/has been paid, so its winners are final/i)).toBeInTheDocument();
  });

  it('shows the server\'s reason when paying fails', async () => {
    serve(settledWeek(), (call) => (call.method === 'POST' ? apiError(409, 'already_paid', 'that prize has already been paid') : undefined));
    const user = userEvent.setup();
    render('admin');
    await winners();

    await user.click(screen.getByRole('button', { name: /mark ayele paid/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^mark paid$/i }));
    expect(await screen.findByText(/already been paid/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('lets an admin settle a finished week after confirming, and shows the result', async () => {
    const unsettled = settledWeek({ settled: false, settledAt: null, winners: [], skipped: [], events: [], sponsor: sponsor() });
    const mock = serve(unsettled, (call, set) => {
      if (call.method === 'POST' && call.path === `${WEEK_PATH}/settle`) {
        const done = settledWeek();
        set(done);
        return json(200, done);
      }
      return undefined;
    });
    const user = userEvent.setup();
    render('admin');

    expect(await screen.findByText('Not settled')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /^winners$/i })).not.toBeInTheDocument();
    // Before settling, the sponsor and prizes can be set.
    expect(screen.getByRole('form', { name: /sponsor and prizes/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /settle this week/i }));
    const dialog = await screen.findByRole('dialog', { name: /settle this week\?/i });
    expect(mock.calls.some((c) => c.method === 'POST')).toBe(false); // nothing is sent until confirmed
    await user.click(within(dialog).getByRole('button', { name: /^settle$/i }));

    expect(await winners()).toBeInTheDocument();
    expect(mock.calls.find((c) => c.method === 'POST')?.path).toBe(`${WEEK_PATH}/settle`);
    expect(screen.getByText('Settled')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: /sponsor and prizes/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /work out the winners again/i })).toBeInTheDocument();
  });

  it('works the winners out again after confirming', async () => {
    const mock = serve(settledWeek(), (call, set) => {
      if (call.method === 'POST' && call.path === `${WEEK_PATH}/resettle`) {
        const done = settledWeek({ events: [event(), event({ id: 2, action: 'resettled', actorId: 1, actorName: 'Admin' })] });
        set(done);
        return json(200, done);
      }
      return undefined;
    });
    const user = userEvent.setup();
    render('admin');
    await winners();

    await user.click(screen.getByRole('button', { name: /work out the winners again/i }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /work out again/i }));
    expect(await screen.findByText('Winners worked out again')).toBeInTheDocument();
    expect(mock.calls.find((c) => c.method === 'POST')?.path).toBe(`${WEEK_PATH}/resettle`);
  });

  it('saves the sponsor and prizes for an unsettled week', async () => {
    const unsettled = settledWeek({ settled: false, settledAt: null, winners: [], skipped: [], events: [] });
    const mock = serve(unsettled, (call, set) => {
      if (call.method === 'PUT') {
        const done = { ...unsettled, assigned: true, sponsor: sponsor({ id: 2, name: 'Second Co' }), amounts: [100, 50, 25] };
        set(done);
        return json(200, done);
      }
      return undefined;
    });
    const user = userEvent.setup();
    render('admin');

    const form = await screen.findByRole('form', { name: /sponsor and prizes/i });
    await waitFor(() => expect(within(form).getByRole('option', { name: 'Second Co' })).toBeInTheDocument());
    await user.selectOptions(within(form).getByLabelText('Sponsor'), 'Second Co');
    for (const [label, value] of [['1st prize (Birr)', '100'], ['2nd prize (Birr)', '50'], ['3rd prize (Birr)', '25']]) {
      await user.clear(within(form).getByLabelText(label));
      await user.type(within(form).getByLabelText(label), value);
    }
    await user.click(within(form).getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(mock.calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = mock.calls.find((c) => c.method === 'PUT');
    expect(put?.path).toBe(WEEK_PATH);
    expect(put?.body).toEqual({ sponsorId: 2, amounts: [100, 50, 25] });
    expect(await screen.findByText(/100 Birr · 50 Birr · 25 Birr/)).toBeInTheDocument();
  });

  it('refuses a prize amount that is not a whole number, without calling the server', async () => {
    const unsettled = settledWeek({ settled: false, settledAt: null, winners: [], skipped: [], events: [] });
    const mock = serve(unsettled);
    const user = userEvent.setup();
    render('admin');

    const form = await screen.findByRole('form', { name: /sponsor and prizes/i });
    await user.clear(within(form).getByLabelText('2nd prize (Birr)'));
    await user.click(within(form).getByRole('button', { name: /^save$/i }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/whole number of Birr/i);
    expect(mock.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('tells an editor an unsettled finished week needs an admin, and a week still on that it is not over', async () => {
    serve(settledWeek({ settled: false, settledAt: null, winners: [], skipped: [], events: [] }));
    const { unmount } = render('editor');
    expect(await screen.findByText(/an admin can settle it/i)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: /sponsor and prizes/i })).not.toBeInTheDocument();
    unmount();

    serve(settledWeek({ final: false, settled: false, settledAt: null, winners: [], skipped: [], events: [] }));
    render('editor');
    expect(await screen.findByText(/isn't over yet/i)).toBeInTheDocument();
  });

  it('says nobody won when a settled week has no winners', async () => {
    serve(settledWeek({ winners: [], skipped: [] }));
    render('admin');
    expect(await screen.findByText(/nobody won this week/i)).toBeInTheDocument();
    expect(screen.getByText(/nobody was skipped/i)).toBeInTheDocument();
  });

  it('shows the error with Retry', async () => {
    let calls = 0;
    mockFetch((call) => (call.path === WEEK_PATH ? (++calls === 1 ? apiError(500, 'internal') : json(200, settledWeek())) : notFound()));
    const user = userEvent.setup();
    render('admin');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't load this week/i);
    await user.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await winners()).toBeInTheDocument();
  });

  it('does not call the server for an address that is not a week', async () => {
    const mock = mockFetch(() => notFound());
    render('admin', '/prizes/last-week');
    expect(await screen.findByText(/that isn't a week/i)).toBeInTheDocument();
    expect(mock.calls).toHaveLength(0);
  });

  it('snaps any day of the week to its Monday', async () => {
    const mock = serve(settledWeek());
    render('admin', '/prizes/2026-11-19');
    await winners();
    expect(mock.calls[0].path).toBe(WEEK_PATH);
  });
});
