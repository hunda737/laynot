import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Sponsor } from '@/api/types';
import { sponsor } from '@/features/prizes/fixtures';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import type { RecordedCall } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { SponsorsPage } from './SponsorsPage';

const routes = [{ path: '/sponsors', element: <SponsorsPage /> }];
const render = () => renderRoutes({ route: '/sponsors', routes, user: makeUser({ role: 'editor' }) });

/** Serves a sponsor list that creates and patches change, as the real server would. */
function serve(initial: Sponsor[], onWrite?: (call: RecordedCall) => Response | undefined) {
  let list = initial;
  return mockFetch((call) => {
    if (call.path === '/v1/admin/sponsors' && call.method === 'GET') return json(200, { sponsors: list });
    const custom = onWrite?.(call);
    if (custom) return custom;
    if (call.path === '/v1/admin/sponsors' && call.method === 'POST') {
      const b = call.body as Partial<Sponsor>;
      const made = sponsor({ id: 9, name: b.name, tagline: b.tagline, color: b.color, phones: b.phones, active: b.active });
      list = [...list, made];
      return json(201, made);
    }
    const m = /^\/v1\/admin\/sponsors\/(\d+)$/.exec(call.path);
    if (m && call.method === 'PATCH') {
      const id = Number(m[1]);
      list = list.map((s) => (s.id === id ? { ...s, ...(call.body as Partial<Sponsor>) } : s));
      return json(200, list.find((s) => s.id === id));
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  });
}

async function table() {
  const t = await screen.findByRole('table', { name: /^sponsors$/i });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return t;
}

describe('<SponsorsPage>', () => {
  it('lists sponsors with their status', async () => {
    serve([sponsor(), sponsor({ id: 2, name: 'Second Co', active: false, phones: [], tagline: { en: '', am: '' } })]);
    render();

    const rows = within(await table()).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('The PS Market')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Buy. Sell. Games.')).toBeInTheDocument();
    expect(within(rows[0]).getByText('+251941709229')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Active')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Inactive')).toBeInTheDocument();
    expect(within(rows[1]).getByRole('button', { name: /^activate second co$/i })).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    serve([]);
    render();
    await table();
    expect(screen.getByText(/no sponsors yet/i)).toBeInTheDocument();
  });

  it('adds a sponsor: sends the cleaned fields and shows it in the list', async () => {
    const mock = serve([]);
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /new sponsor/i }));
    const dialog = await screen.findByRole('dialog', { name: /new sponsor/i });
    const save = within(dialog).getByRole('button', { name: /add sponsor/i });
    expect(save).toBeDisabled(); // a name is needed

    await user.type(within(dialog).getByLabelText('Name'), 'Hana Café');
    await user.type(within(dialog).getByLabelText('Tagline (English)'), 'Coffee first');
    await user.type(within(dialog).getByLabelText('Tagline (አማርኛ)'), 'ቡና');
    await user.clear(within(dialog).getByLabelText('Colour'));
    await user.type(within(dialog).getByLabelText('Colour'), '#112233');
    await user.type(within(dialog).getByLabelText(/phone numbers/i), '0911 234 567{Enter}  0922334455 {Enter}');
    await user.click(save);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const post = mock.calls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({
      name: 'Hana Café',
      tagline: { en: 'Coffee first', am: 'ቡና' },
      color: '#112233',
      logoUrl: '',
      linkUrl: '',
      phones: ['0911 234 567', '0922334455'],
      active: true,
    });
    expect(within(await table()).getByText('Hana Café')).toBeInTheDocument();
  });

  it("keeps the dialog open and shows the server's message when it refuses a sponsor", async () => {
    serve([], (call) => (call.method === 'POST' ? apiError(400, 'sponsor_invalid', 'the colour must look like #B5386A') : undefined));
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /new sponsor/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'X');
    await user.click(within(dialog).getByRole('button', { name: /add sponsor/i }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('the colour must look like #B5386A');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('edits a sponsor with its current values filled in', async () => {
    const mock = serve([sponsor({ phones: ['+251941709229', '+251950029922'] })]);
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /^edit the ps market$/i }));
    const dialog = await screen.findByRole('dialog', { name: /edit the ps market/i });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('The PS Market');
    expect(within(dialog).getByLabelText('Colour')).toHaveValue('#B5386A');
    expect(within(dialog).getByLabelText(/phone numbers/i)).toHaveValue('+251941709229\n+251950029922');

    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'PS Market');
    await user.click(within(dialog).getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const patch = mock.calls.find((c) => c.method === 'PATCH');
    expect(patch?.path).toBe('/v1/admin/sponsors/1');
    expect(patch?.body).toMatchObject({ name: 'PS Market', color: '#B5386A', phones: ['+251941709229', '+251950029922'], active: true });
    expect(within(await table()).getByText('PS Market')).toBeInTheDocument();
  });

  it('deactivates and reactivates a sponsor without a form', async () => {
    const mock = serve([sponsor()]);
    const user = userEvent.setup();
    render();
    await table();

    await user.click(screen.getByRole('button', { name: /^deactivate the ps market$/i }));
    await waitFor(() => expect(within(screen.getByRole('table')).getByText('Inactive')).toBeInTheDocument());
    expect(mock.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ active: false });

    await user.click(screen.getByRole('button', { name: /^activate the ps market$/i }));
    await waitFor(() => expect(within(screen.getByRole('table')).getByText('Active')).toBeInTheDocument());
    expect(mock.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({ active: true });
  });

  it('shows the error with Retry', async () => {
    let calls = 0;
    mockFetch(() => (++calls === 1 ? apiError(500, 'internal') : json(200, { sponsors: [sponsor()] })));
    const user = userEvent.setup();
    render();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't load the sponsors/i);
    await user.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('The PS Market')).toBeInTheDocument();
  });
});
