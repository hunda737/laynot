import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminRoom, LiveEvent } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { room } from './fixtures';
import { LivePage } from './LivePage';

const toDataURL = vi.hoisted(() => vi.fn());
vi.mock('qrcode', () => ({ default: { toDataURL } })); // draws on a canvas, which jsdom doesn't have
const LINK = 'https://t.me/a_bot/play?startapp=e_live';

beforeEach(() => {
  toDataURL.mockReset().mockResolvedValue('data:image/png;base64,QR');
});

const render = (role: 'admin' | 'editor' = 'admin') => renderRoutes({ route: '/live', routes: [{ path: '/live', element: <LivePage /> }], user: makeUser({ role }) });

function serve(start: Partial<LiveEvent>, rooms: AdminRoom[] = [room({ phase: 'lobby', index: -1, startedAt: null })]) {
  let event: LiveEvent = { link: LINK, on: false, gameId: null, ...start };
  return mockFetch((call) => {
    if (call.path === '/v1/admin/rooms') return json(200, { rooms });
    if (call.path !== '/v1/admin/event-room') return apiError(404, 'not_found');
    if (call.method === 'PUT') {
      const { gameId } = call.body as { gameId: string | null };
      if (gameId && !rooms.some((r) => r.id === gameId && r.phase !== 'final')) return apiError(404, 'room_not_found', 'That room has closed.');
      event = { ...event, on: gameId !== null, gameId };
    }
    return json(200, event);
  });
}
const panel = async () => within(await screen.findByRole('region', { name: 'Live event' }));

describe('the live event on <LivePage>', () => {
  it('shows the link and a QR code of exactly that link, to copy and to download', async () => {
    serve({});
    const user = userEvent.setup();
    render();
    const p = await panel();
    expect(p.getByLabelText('Link for every event')).toHaveValue(LINK);
    expect(await p.findByRole('img', { name: /qr code/i })).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(toDataURL.mock.calls[0][0]).toBe(LINK);
    expect(p.getByRole('link', { name: 'Download QR code' })).toHaveAttribute('download', 'laynot-live-event.png');
    await user.click(p.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
  });

  it('lets an admin make an open room the event room, and end the event', async () => {
    const mock = serve({});
    const user = userEvent.setup();
    render();
    const p = await panel();
    expect(p.getByText('No event')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Make event room' }));
    expect(await p.findByText('Event on')).toBeInTheDocument();
    expect(p.getByText('4821')).toBeInTheDocument();
    expect(screen.getByText('Event room')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make event room' })).not.toBeInTheDocument();

    await user.click(p.getByRole('button', { name: 'End event' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'End event' }));
    expect(await p.findByText('No event')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mock.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ gameId: '4821-lk3j9x' }, { gameId: null }]);
  });

  it('is read-only for an editor', async () => {
    serve({ on: true, gameId: '4821-lk3j9x' });
    render('editor');
    const p = await panel();
    expect(await p.findByText('4821')).toBeInTheDocument();
    expect(p.getByLabelText('Link for every event')).toHaveValue(LINK);
    expect(screen.queryByRole('button', { name: /event/i })).not.toBeInTheDocument();
  });

  it('says when the event has no open room, and offers no finished one', async () => {
    serve({ on: true }, [room({ phase: 'final' })]);
    render();
    expect((await panel()).getByText(/no room is open for the event/i)).toBeInTheDocument();
    await screen.findByRole('link', { name: '4821' });
    expect(screen.queryByRole('button', { name: 'Make event room' })).not.toBeInTheDocument();
  });

  it('says what to set when the server has no link', async () => {
    serve({ link: '' });
    render();
    expect((await panel()).getByText('TG_BOT')).toBeInTheDocument();
    expect(toDataURL).not.toHaveBeenCalled();
  });

  it('shows no event on a server without events', async () => {
    mockFetch((call) => (call.path === '/v1/admin/rooms' ? json(200, { rooms: [room()] }) : apiError(404, 'not_found')));
    render();
    await screen.findByRole('link', { name: '4821' });
    expect(screen.queryByRole('region', { name: 'Live event' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make event room' })).not.toBeInTheDocument();
  });
});
