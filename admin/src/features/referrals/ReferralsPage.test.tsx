import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminReferral, ReferralSettings, ReferralStats } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { referral, settings } from './fixtures';
import { ReferralsPage } from './ReferralsPage';

const routes = [{ path: '/referrals', element: <ReferralsPage /> }];
const render = (role: 'admin' | 'editor' = 'admin', route = '/referrals') => renderRoutes({ route, routes, user: makeUser({ role }) });

function statsOf(list: AdminReferral[]): ReferralStats {
  return {
    invited: list.length,
    qualified: list.filter((r) => r.status === 'qualified' || r.status === 'rewarded').length,
    rewarded: list.filter((r) => r.status === 'rewarded').length,
    flagged: list.filter((r) => r.flagged).length,
    coinsPaid: list.reduce((n, r) => n + r.coinsPaid, 0),
  };
}

/** A stateful stand-in for the referral endpoints. */
function serve(initial: AdminReferral[], initialSettings: ReferralSettings = settings()) {
  let list = initial;
  let current = initialSettings;
  return mockFetch((call) => {
    if (call.path === '/v1/admin/referrals/settings') {
      if (call.method === 'PUT') {
        current = { ...current, ...(call.body as Partial<ReferralSettings>) };
      }
      return json(200, current);
    }
    if (call.path === '/v1/admin/referrals' && call.method === 'GET') return json(200, { referrals: list, stats: statsOf(list) });
    const m = /^\/v1\/admin\/referrals\/(\d+)(\/revoke)?$/.exec(call.path);
    if (m) {
      const id = Number(m[1]);
      const patch = m[2] ? { status: 'revoked' as const, coinsPaid: 0 } : (call.body as Partial<AdminReferral>);
      list = list.map((r) => (r.id === id ? { ...r, ...patch } : r));
      return json(200, list.find((r) => r.id === id));
    }
    return apiError(404, 'not_found');
  });
}

async function table() {
  const t = await screen.findByRole('table', { name: /^referrals$/i });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return t;
}

describe('<ReferralsPage>', () => {
  it('lists referrals with status, flags and the program totals', async () => {
    serve([referral(), referral({ id: 2, refereeId: 21, refereeName: null, status: 'pending', coinsPaid: 0, rewardedAt: null, flagged: true, flagReason: 'Same device' })]);
    render();

    const rows = within(await table()).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Hana (User #10)')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Dawit (User #20)')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Rewarded')).toBeInTheDocument();
    expect(within(rows[1]).getByText('User #21')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Flagged')).toHaveAttribute('title', 'Same device');

    const totals = screen.getByLabelText(/referral totals/i);
    expect(within(totals).getByText('Coins paid').nextElementSibling).toHaveTextContent('40');
    expect(within(totals).getByText('Flagged').nextElementSibling).toHaveTextContent('1');
  });

  it('shows an empty state', async () => {
    serve([]);
    render();
    await table();
    expect(screen.getByText(/nobody has joined through an invite yet/i)).toBeInTheDocument();
  });

  it('saves new settings as an admin', async () => {
    const mock = serve([]);
    const user = userEvent.setup();
    render();

    const input = await screen.findByLabelText('Inviter coins');
    const save = screen.getByRole('button', { name: /^save$/i });
    expect(save).toBeDisabled();
    await user.clear(input);
    await user.type(input, '60');
    await user.click(save);

    await waitFor(() => expect(mock.calls.find((c) => c.method === 'PUT')?.body).toEqual({ enabled: true, referrerCoins: 60, refereeCoins: 30, dailyCap: 5, lifetimeCap: 50 }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled());
  });

  it('refuses values above the server limits', async () => {
    serve([]);
    const user = userEvent.setup();
    render();

    const input = await screen.findByLabelText('Rewards per day');
    await user.clear(input);
    await user.type(input, '500');
    expect(screen.getByText('A whole number from 0 to 100')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
  });

  it('shows editors the rules without a form', async () => {
    serve([referral()]);
    render('editor');
    await table();
    expect(screen.getByText(/an admin can change these/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Inviter coins')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /revoke reward for/i })).not.toBeInTheDocument();
  });

  it('revokes a reward only with a reason', async () => {
    const mock = serve([referral()]);
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /revoke reward for dawit/i }));
    const dialog = await screen.findByRole('dialog', { name: /revoke this reward/i });
    const confirm = within(dialog).getByRole('button', { name: /^revoke reward$/i });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/why/i), 'Same phone as the inviter');
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = mock.calls.find((c) => c.method === 'POST');
    expect(post?.path).toBe('/v1/admin/referrals/1/revoke');
    expect(post?.body).toEqual({ note: 'Same phone as the inviter' });
    expect(await within(await table()).findByText('Revoked')).toBeInTheDocument();
  });

  it('flags and clears a referral', async () => {
    const mock = serve([referral()]);
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /^flag dawit/i }));
    expect(await within(await table()).findByText('Flagged')).toBeInTheDocument();
    expect(mock.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ flagged: true });
    await user.click(screen.getByRole('button', { name: /^clear flag on dawit/i }));
    await waitFor(() => expect(within(screen.getByRole('table')).queryByText('Flagged')).not.toBeInTheDocument());
  });

  it("says so when the server doesn't have referrals yet", async () => {
    mockFetch(() => apiError(404, 'not_found', 'not found'));
    render();
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => /isn't available on this server yet/i.test(a.textContent ?? ''))).toBe(true);
  });

  it('shows the list error with Retry', async () => {
    let list = 0;
    mockFetch((call) => {
      if (call.path.endsWith('/settings')) return json(200, settings());
      return ++list === 1 ? apiError(500, 'internal') : json(200, { referrals: [referral()], stats: statsOf([referral()]) });
    });
    const user = userEvent.setup();
    render();
    const alert = await screen.findByText(/couldn't load referrals/i);
    await user.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Hana (User #10)')).toBeInTheDocument();
  });
});
