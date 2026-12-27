import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Broadcast } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import type { RecordedCall } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { BroadcastsPage } from './BroadcastsPage';

const item = (over: Partial<Broadcast> = {}): Broadcast => ({
  id: 1, title: 'Old news', body: 'x', hasImage: true, buttons: [{ text: 'Play', kind: 'play' }], audience: 'all', status: 'done',
  total: 10, sent: 8, blocked: 1, failed: 1, createdBy: 'Boss', createdAt: '2026-12-27T10:00:00Z', finishedAt: '2026-12-27T10:01:00Z', ...over,
});

function serve({ items = [] as Broadcast[], online = true, onWrite }: { items?: Broadcast[]; online?: boolean; onWrite?: (c: RecordedCall) => Response | undefined } = {}) {
  return mockFetch((call) => {
    if (call.method === 'GET') return json(200, { broadcasts: items, bot: { online, audience: { all: 12, en: 9, am: 3 } } });
    const custom = onWrite?.(call);
    if (custom) return custom;
    if (call.path === '/v1/admin/broadcast-images') return json(201, { id: 44 });
    return json(call.path.endsWith('/cancel') ? 200 : 201, item());
  });
}
const render = () => renderRoutes({ route: '/broadcasts', routes: [{ path: '/broadcasts', element: <BroadcastsPage /> }], user: makeUser({ role: 'admin' }) });
const posts = (mock: ReturnType<typeof mockFetch>, path = '/v1/admin/broadcasts') => mock.calls.filter((c) => c.method === 'POST' && c.path === path);
const picture = (type = 'image/png', size = 4) => new File([new Uint8Array(size)], 'a', { type });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('<BroadcastsPage>', () => {
  it('previews, asks to confirm with the number of players, then sends everything', async () => {
    const mock = serve();
    const user = userEvent.setup();
    render();
    await screen.findByText(/reaches 12 players/i);

    await user.type(screen.getByLabelText('Title'), 'Big news');
    await user.type(screen.getByLabelText('Description'), 'Play today');
    await user.upload(screen.getByLabelText('Image'), picture());
    await user.click(screen.getByRole('button', { name: 'Add a button' }));
    await user.click(screen.getByRole('button', { name: 'Add a button' }));
    await user.type(screen.getByLabelText('Button 2 text'), 'Site');
    await user.type(screen.getByLabelText('Button 2 link'), 'https://x.example');
    await user.selectOptions(screen.getByLabelText('Send to'), 'am');

    const preview = screen.getByRole('region', { name: 'Preview' });
    expect(within(preview).getByText('Big news')).toBeInTheDocument();
    expect(within(preview).getByAltText('Chosen picture')).toBeInTheDocument();
    expect(within(preview).getByText('▶ Play')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send…' }));
    expect(posts(mock)).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send to 3 players' }));

    await waitFor(() => expect(posts(mock)).toHaveLength(1));
    expect(posts(mock)[0].body).toEqual({
      title: 'Big news', body: 'Play today', imageId: 44, audience: 'am', test: false,
      buttons: [{ text: '▶ Play', kind: 'play' }, { text: 'Site', kind: 'link', url: 'https://x.example' }],
    });
    expect(posts(mock, '/v1/admin/broadcast-images')[0].headers['Content-Type']).toBe('image/png');
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('')); // ready for the next one
  });

  it('a test keeps the message, and the picture is uploaded only once', async () => {
    const mock = serve();
    const user = userEvent.setup();
    render();
    await screen.findByText(/reaches 12 players/i);
    await user.type(screen.getByLabelText('Title'), 'Hi');
    await user.upload(screen.getByLabelText('Image'), picture());
    for (const n of [1, 2]) {
      await user.click(screen.getByRole('button', { name: 'Send a test to me' }));
      await waitFor(() => expect(posts(mock)).toHaveLength(n));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send a test to me' })).toBeEnabled());
    }
    expect(posts(mock)[1].body).toMatchObject({ test: true, imageId: 44 });
    expect(posts(mock, '/v1/admin/broadcast-images')).toHaveLength(1);
    expect(screen.getByLabelText('Title')).toHaveValue('Hi');
  });

  it('cannot be sent while empty, with a bad link or with a wrong file', async () => {
    serve();
    const user = userEvent.setup({ applyAccept: false });
    render();
    await screen.findByText(/reaches 12 players/i);
    const send = screen.getByRole('button', { name: 'Send…' });
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText('Title'), 'Hi');
    expect(send).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Add a button' }));
    await user.selectOptions(screen.getByLabelText('Button 1 opens'), 'link');
    await user.type(screen.getByLabelText('Button 1 link'), 'http://x.example');
    expect(screen.getByText('The link must start with https://')).toBeInTheDocument();
    expect(send).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove button 1' }));
    expect(send).toBeEnabled();
    await user.upload(screen.getByLabelText('Image'), picture('image/gif'));
    expect(screen.getByText('Choose a JPG or PNG picture.')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Image'), picture('image/png', 5 * 1024 * 1024 + 1));
    expect(screen.getByText(/larger than 5 mb/i)).toBeInTheDocument();
  });

  it('allows less text with a picture', async () => {
    serve();
    const user = userEvent.setup();
    render();
    await screen.findByText(/reaches 12 players/i);
    await user.click(screen.getByLabelText('Description'));
    await user.paste('a'.repeat(1001));
    expect(screen.getByRole('button', { name: 'Send…' })).toBeEnabled();
    await user.upload(screen.getByLabelText('Image'), picture());
    expect(screen.getByText(/too long: 1001 of 1000/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send…' })).toBeDisabled();
  });

  it('says when the bot is off, and blocks sending', async () => {
    serve({ online: false });
    const user = userEvent.setup();
    render();
    expect(await screen.findByText(/the bot is not running/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Title'), 'Hi');
    expect(screen.getByRole('button', { name: 'Send a test to me' })).toBeDisabled();
  });

  it("shows the server's refusal and keeps the message", async () => {
    serve({ onWrite: () => apiError(409, 'no_telegram', 'your account has no Telegram') });
    const user = userEvent.setup();
    render();
    await screen.findByText(/reaches 12 players/i);
    await user.type(screen.getByLabelText('Title'), 'Hi');
    await user.click(screen.getByRole('button', { name: 'Send a test to me' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('your account has no Telegram');
    expect(screen.getByLabelText('Title')).toHaveValue('Hi');
  });

  it('lists what was sent and can stop one that is going out', async () => {
    const mock = serve({ items: [item({ id: 2, title: 'Going', status: 'sending', sent: 3 }), item()] });
    const user = userEvent.setup();
    render();
    expect(await screen.findByText('3 of 10')).toBeInTheDocument();
    expect(screen.getAllByText('1 blocked the bot, 1 failed')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Stop Going' }));
    await waitFor(() => expect(posts(mock, '/v1/admin/broadcasts/2/cancel')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Stop Old news' })).not.toBeInTheDocument();
  });
});
