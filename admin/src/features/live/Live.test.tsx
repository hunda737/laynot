import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminRoomDetail } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { detail, player, room } from './fixtures';
import { LivePage, pollWhileWorking, ROOMS_REFRESH_MS } from './LivePage';
import { LiveRoomPage } from './LiveRoomPage';

const routes = [
  { path: '/live', element: <LivePage /> },
  { path: '/live/:id', element: <LiveRoomPage /> },
];
const render = (route: string, role: 'admin' | 'editor' = 'admin') => renderRoutes({ route, routes, user: makeUser({ role }) });

async function table(name: RegExp) {
  const t = await screen.findByRole('table', { name });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return t;
}

/** A stateful stand-in for the live room endpoints. */
function serve(initial: AdminRoomDetail) {
  let current: AdminRoomDetail | null = initial;
  return mockFetch((call) => {
    if (call.path === '/v1/admin/rooms' && call.method === 'GET') return json(200, { rooms: current ? [current.room] : [] });
    if (call.path.endsWith('/close') && call.method === 'POST') {
      current = null;
      return json(204);
    }
    const kick = /\/players\/(\d+)\/kick$/.exec(call.path);
    if (kick && call.method === 'POST' && current) {
      const users = current.players.filter((p) => p.userId !== Number(kick[1]));
      current = { room: { ...current.room, players: users.length }, players: users };
      return json(200, current);
    }
    if (/^\/v1\/admin\/rooms\/[^/]+$/.test(call.path) && call.method === 'GET') return current ? json(200, current) : apiError(404, 'room_not_found', 'gone');
    return apiError(404, 'not_found');
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('<LivePage>', () => {
  it('lists the open rooms with code, host, players and stage, linking to the room', async () => {
    serve(detail());
    render('/live');

    const rows = within(await table(/^live rooms$/i)).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('link', { name: '4821' })).toHaveAttribute('href', '/live/4821-lk3j9x');
    expect(within(rows[0]).getByText('Hana (User #10)')).toBeInTheDocument();
    expect(within(rows[0]).getByText('3 / 20')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Question')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Question 3 of 7')).toBeInTheDocument();
  });

  it('shows a lobby without a question count', async () => {
    mockFetch(() => json(200, { rooms: [room({ phase: 'lobby', index: -1, startedAt: null })] }));
    render('/live');
    const row = within(await table(/^live rooms$/i)).getAllByRole('row')[1];
    expect(within(row).getByText('In the lobby')).toBeInTheDocument();
    expect(within(row).queryByText(/question \d/i)).not.toBeInTheDocument();
  });

  it('shows an empty state when no room is open', async () => {
    mockFetch(() => json(200, { rooms: [] }));
    render('/live');
    await table(/^live rooms$/i);
    expect(screen.getByText(/no rooms are open/i)).toBeInTheDocument();
  });

  it("says so when the server doesn't have live rooms yet, and does not keep asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mock = mockFetch(() => apiError(404, 'not_found', 'not found'));
    render('/live');
    expect(await screen.findByText(/live rooms isn't available on this server yet/i)).toBeInTheDocument();
    const asked = mock.count('/v1/admin/rooms');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROOMS_REFRESH_MS * 3);
    });
    expect(mock.count('/v1/admin/rooms')).toBe(asked);
  });

  it('asks again every few seconds, so a room that opens shows up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let rooms = [] as ReturnType<typeof room>[];
    const mock = mockFetch(() => json(200, { rooms }));
    render('/live');
    await table(/^live rooms$/i);
    expect(screen.getByText(/no rooms are open/i)).toBeInTheDocument();
    expect(mock.count('/v1/admin/rooms')).toBe(1);

    rooms = [room()];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROOMS_REFRESH_MS + 100);
    });
    expect(await screen.findByRole('link', { name: '4821' })).toBeInTheDocument();
    expect(mock.count('/v1/admin/rooms')).toBeGreaterThanOrEqual(2);
  });

  it('keeps the last list and says so when a refresh fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fail = false;
    mockFetch(() => (fail ? apiError(500, 'server_error', 'boom') : json(200, { rooms: [room()] })));
    render('/live');
    await table(/^live rooms$/i);
    fail = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROOMS_REFRESH_MS + 100);
    });
    expect(await screen.findByText(/couldn't refresh/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '4821' })).toBeInTheDocument();
  });
});

describe('pollWhileWorking', () => {
  it('polls normally, and stops only when the first load failed', () => {
    expect(pollWhileWorking({ state: { status: 'success', data: {} } }, 5000)).toBe(5000);
    expect(pollWhileWorking({ state: { status: 'pending', data: undefined } }, 5000)).toBe(5000);
    expect(pollWhileWorking({ state: { status: 'error', data: {} } }, 5000)).toBe(5000);
    expect(pollWhileWorking({ state: { status: 'error', data: undefined } }, 5000)).toBe(false);
  });
});

describe('<LiveRoomPage>', () => {
  it('shows the room and its players, with scores and who is disconnected', async () => {
    serve(detail());
    render('/live/4821-lk3j9x');

    expect(await screen.findByRole('heading', { name: 'Room 4821' })).toBeInTheDocument();
    const t = await table(/^players$/i);
    const rows = within(t).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('Host')).toBeInTheDocument();
    expect(within(rows[0]).getByText('290')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Disconnected')).toBeInTheDocument();
    expect(screen.getByText('3 of 20 places taken. Highest score first. This page refreshes every few seconds.')).toBeInTheDocument();
  });

  it('finds a player by name or id in a room of 200', async () => {
    const players = Array.from({ length: 200 }, (_, i) => player({ userId: i + 1, name: `Player ${i + 1}`, host: i === 0 }));
    serve(detail({ room: room({ players: 200, maxPlayers: 200 }), players }));
    const user = userEvent.setup();
    render('/live/4821-lk3j9x');
    const t = await table(/^players$/i);
    expect(within(t).getAllByRole('row')).toHaveLength(201);
    await user.type(screen.getByRole('searchbox', { name: 'Find a player' }), 'player 157');
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Find a player' }), 'x');
    expect(screen.getByText('No player with that name')).toBeInTheDocument();
  });

  it('shows dashes for scores before the game starts', async () => {
    serve(detail({ room: room({ phase: 'lobby', index: -1, startedAt: null }), players: [player({ score: null, correct: null })] }));
    render('/live/4821-lk3j9x');
    const rows = within(await table(/^players$/i)).getAllByRole('row').slice(1);
    expect(within(rows[0]).getAllByText('–')).toHaveLength(2);
  });

  it('lets an admin close the room with a written reason, then returns to the list', async () => {
    const mock = serve(detail());
    const user = userEvent.setup();
    render('/live/4821-lk3j9x');

    await user.click(await screen.findByRole('button', { name: 'Close room' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Close room' });
    expect(confirm).toBeDisabled(); // a reason is required
    await user.type(within(dialog).getByLabelText(/why/i), 'Abusive room name');
    await user.click(confirm);

    await waitFor(() => expect(mock.calls.find((c) => c.path.endsWith('/close'))?.body).toEqual({ note: 'Abusive room name' }));
    expect(await screen.findByText('Room closed')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Live rooms' })).toBeInTheDocument();
  });

  it('lets an admin remove a player with a written reason, but never the host', async () => {
    const mock = serve(detail());
    const user = userEvent.setup();
    render('/live/4821-lk3j9x');

    const rows = within(await table(/^players$/i)).getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    await user.click(within(rows[1]).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/why/i), 'Offensive name');
    await user.click(within(dialog).getByRole('button', { name: 'Remove player' }));

    await waitFor(() => expect(mock.calls.find((c) => c.path.endsWith('/players/20/kick'))?.body).toEqual({ note: 'Offensive name' }));
    await waitFor(() => expect(screen.queryByText('Dawit (User #20)')).not.toBeInTheDocument());
    expect(screen.getByText('Player removed')).toBeInTheDocument();
  });

  it('is read-only for an editor: no close or remove buttons', async () => {
    serve(detail());
    render('/live/4821-lk3j9x', 'editor');
    await table(/^players$/i);
    expect(screen.queryByRole('button', { name: 'Close room' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  });

  it('says the room has closed when it is gone, and does not keep asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mock = mockFetch(() => apiError(404, 'room_not_found', 'gone'));
    render('/live/4821-lk3j9x');
    expect(await screen.findByText('This room has closed')).toBeInTheDocument();
    const asked = mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mock.calls.length).toBe(asked);
  });

  it("says so when the server doesn't have live rooms yet", async () => {
    mockFetch(() => apiError(404, 'not_found', 'not found'));
    render('/live/4821-lk3j9x');
    expect(await screen.findByText(/live rooms isn't available on this server yet/i)).toBeInTheDocument();
  });
});
