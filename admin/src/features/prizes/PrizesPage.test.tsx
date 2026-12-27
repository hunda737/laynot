import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { summary } from './fixtures';
import { PrizesPage } from './PrizesPage';

const routes = [{ path: '/prizes', element: <PrizesPage /> }];
const render = () => renderRoutes({ route: '/prizes', routes, user: makeUser({ role: 'editor' }) });

async function loaded() {
  await waitFor(() => expect(screen.queryAllByTestId('skeleton-row')).toHaveLength(0));
  return screen.getByRole('table', { name: /prize weeks/i });
}

describe('<PrizesPage>', () => {
  it('lists weeks with their status and how far the payouts have got', async () => {
    mockFetch(() =>
      json(200, {
        weeks: [
          summary({ weekStart: '2026-11-16', weekEnd: '2026-11-22' }),
          summary({ weekStart: '2026-11-09', weekEnd: '2026-11-15', settled: false, settledAt: null, sponsorName: null, winners: 0, claimed: 0, paid: 0, totalAmount: 0 }),
          summary({ weekStart: '2026-11-30', weekEnd: '2026-12-06', final: false, settled: false, settledAt: null }),
        ],
      }),
    );
    render();

    const rows = within(await loaded()).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);

    // Settled: winners, who gave a number, who was paid and the total.
    expect(within(rows[0]).getByText('Mon 16 Nov – Sun 22 Nov')).toHaveAttribute('href', '/prizes/2026-11-16');
    expect(within(rows[0]).getByText('Settled')).toBeInTheDocument();
    expect(within(rows[0]).getByText('The PS Market')).toBeInTheDocument();
    expect(within(rows[0]).getByText('2 of 3')).toBeInTheDocument();
    expect(within(rows[0]).getByText('1 of 3')).toBeInTheDocument();
    expect(within(rows[0]).getByText('5,250 Birr')).toBeInTheDocument();

    // A finished week nobody has settled, and one that is still to come.
    expect(within(rows[1]).getByText('Needs settling')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Not over yet')).toBeInTheDocument();

    expect(screen.getByText(/1 finished week is not settled/i)).toBeInTheDocument();
  });

  it('says nothing about settling when every finished week is settled', async () => {
    mockFetch(() => json(200, { weeks: [summary()] }));
    render();
    await loaded();
    expect(screen.queryByText(/not settled/i)).not.toBeInTheDocument();
  });

  it('shows an empty state before any week is over', async () => {
    mockFetch(() => json(200, { weeks: [] }));
    render();
    await loaded();
    expect(screen.getByText(/no weeks yet/i)).toBeInTheDocument();
  });

  it('shows the error, and Retry loads the list again', async () => {
    let calls = 0;
    mockFetch(() => (++calls === 1 ? apiError(500, 'internal') : json(200, { weeks: [summary()] })));
    const { default: userEvent } = await import('@testing-library/user-event');
    render();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't load the prize weeks/i);
    await userEvent.setup().click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Settled')).toBeInTheDocument();
  });
});
