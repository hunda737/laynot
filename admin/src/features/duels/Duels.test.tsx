import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminDuelDetail } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { detail, duel } from './fixtures';
import { DuelDetailPage } from './DuelDetailPage';
import { DuelsPage } from './DuelsPage';

const routes = [
  { path: '/duels', element: <DuelsPage /> },
  { path: '/duels/:id', element: <DuelDetailPage /> },
];
const render = (route: string, role: 'admin' | 'editor' = 'admin') => renderRoutes({ route, routes, user: makeUser({ role }) });

async function table(name: RegExp) {
  const t = await screen.findByRole('table', { name });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return t;
}

/** A stateful stand-in for the duel endpoints. */
function serve(initial: AdminDuelDetail) {
  let current = initial;
  return mockFetch((call) => {
    if (call.path === '/v1/admin/duels' && call.method === 'GET') return json(200, { duels: [current.duel] });
    if (call.path.endsWith('/void') && call.method === 'POST') {
      current = { ...current, duel: { ...current.duel, status: 'voided' }, voidNote: (call.body as { note: string }).note };
      return json(200, current);
    }
    if (/^\/v1\/admin\/duels\/[^/]+$/.test(call.path) && call.method === 'GET') return json(200, current);
    return apiError(404, 'not_found');
  });
}

describe('<DuelsPage>', () => {
  it('lists duels with players, score and status, linking to the detail page', async () => {
    serve(detail());
    render('/duels');

    const rows = within(await table(/^duels$/i)).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('link', { name: 'Hana (User #10) vs Dawit (User #20)' })).toHaveAttribute('href', '/duels/k3j9');
    expect(within(rows[0]).getByText('620 – 480')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Finished')).toBeInTheDocument();
  });

  it('shows an open challenge as "anyone" with a dash for the missing score', async () => {
    mockFetch(() => json(200, { duels: [duel({ status: 'open', opponentId: null, opponentName: null, challengerScore: 540, opponentScore: null, winnerId: null, finishedAt: null })] }));
    render('/duels');
    const row = within(await table(/^duels$/i)).getAllByRole('row')[1];
    expect(within(row).getByRole('link', { name: 'Hana (User #10) vs anyone' })).toBeInTheDocument();
    expect(within(row).getByText('540 – –')).toBeInTheDocument();
    expect(within(row).getByText('Open challenge')).toBeInTheDocument();
  });

  it('sends the status filter and search to the server', async () => {
    const mock = serve(detail());
    const user = userEvent.setup();
    render('/duels?status=waiting&q=hana');
    await table(/^duels$/i);
    expect(mock.calls[0].url.searchParams.get('status')).toBe('waiting');
    expect(mock.calls[0].url.searchParams.get('q')).toBe('hana');
    await user.selectOptions(screen.getByLabelText('Status'), 'finished');
    await waitFor(() => expect(mock.calls.some((c) => c.url.searchParams.get('status') === 'finished')).toBe(true));
  });

  it('shows an empty state', async () => {
    mockFetch(() => json(200, { duels: [] }));
    render('/duels');
    await table(/^duels$/i);
    expect(screen.getByText(/nobody has started a duel yet/i)).toBeInTheDocument();
  });

  it("says so when the server doesn't have duels yet", async () => {
    mockFetch(() => apiError(404, 'not_found', 'not found'));
    render('/duels');
    expect(await screen.findByText(/duels isn't available on this server yet/i)).toBeInTheDocument();
  });
});

describe('<DuelDetailPage>', () => {
  it("shows both players' answers question by question, and the winner", async () => {
    serve(detail());
    render('/duels/k3j9');

    const answers = await screen.findByRole('table', { name: /^answers$/i });
    const rows = within(answers).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('150')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Timed out')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Wrong')).toBeInTheDocument();
    expect(screen.getByText('Hana (User #10)', { selector: 'dd' })).toBeInTheDocument(); // the winner tile
  });

  it('shows "Not played" for a player who has not played yet', async () => {
    serve(detail({ duel: duel({ status: 'waiting', opponentScore: null, winnerId: null, finishedAt: null }), opponentAnswers: null }));
    render('/duels/k3j9');
    const answers = await screen.findByRole('table', { name: /^answers$/i });
    expect(within(answers).getAllByText('Not played')).toHaveLength(3);
  });

  it('voids a duel only with a reason, and then shows why', async () => {
    const mock = serve(detail());
    const user = userEvent.setup();
    render('/duels/k3j9');
    await screen.findByRole('table', { name: /^answers$/i });

    await user.click(screen.getByRole('button', { name: /^void duel$/i }));
    const dialog = await screen.findByRole('dialog', { name: /void this duel/i });
    const confirm = within(dialog).getByRole('button', { name: /^void duel$/i });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/why/i), 'Both players used one phone');
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mock.calls.find((c) => c.path.endsWith('/void'))?.body).toEqual({ note: 'Both players used one phone' });
    expect(await screen.findByText('This duel was voided')).toBeInTheDocument();
    expect(screen.getByText(/both players used one phone/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^void duel$/i })).not.toBeInTheDocument();
  });

  it('gives editors a read-only view', async () => {
    serve(detail());
    render('/duels/k3j9', 'editor');
    await screen.findByRole('table', { name: /^answers$/i });
    expect(screen.queryByRole('button', { name: /void duel/i })).not.toBeInTheDocument();
  });

  it('says when the duel does not exist', async () => {
    mockFetch(() => apiError(404, 'duel_not_found', ''));
    render('/duels/zzzz');
    expect(await screen.findByText(/that duel doesn't exist/i)).toBeInTheDocument();
  });
});
