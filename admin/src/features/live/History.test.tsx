import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { game, gameDetail } from './fixtures';
import { LiveGamePage } from './LiveGamePage';
import { LiveHistoryPage } from './LiveHistoryPage';
import { LivePage } from './LivePage';
import { LiveRoomPage } from './LiveRoomPage';

const routes = [
  { path: '/live', element: <LivePage /> },
  { path: '/live/:id', element: <LiveRoomPage /> },
  { path: '/live/history', element: <LiveHistoryPage /> },
  { path: '/live/history/:id', element: <LiveGamePage /> },
];
const render = (route: string) => renderRoutes({ route, routes, user: makeUser({ role: 'editor' }) });

async function rows(name: RegExp) {
  const t = await screen.findByRole('table', { name });
  await waitFor(() => expect(within(t).queryAllByTestId('skeleton-row')).toHaveLength(0));
  return within(t).queryAllByRole('row').slice(1);
}

describe('live room history', () => {
  it('is a tab beside the open rooms', async () => {
    mockFetch((call) => (call.path.startsWith('/v1/admin/room-history') ? json(200, { games: [game()], total: 1, page: 1 }) : json(200, { rooms: [] })));
    const user = userEvent.setup();
    render('/live');
    await user.click(await screen.findByRole('link', { name: 'History' }));
    const [row] = await rows(/^past games$/i);
    expect(within(row).getByRole('link', { name: '4821' })).toHaveAttribute('href', '/live/history/4821-lk3j9x');
    expect(within(row).getByText('Hana (User #10)')).toBeInTheDocument();
    expect(within(row).getByText('Finished')).toBeInTheDocument();
  });

  it('pages through older games', async () => {
    const mock = mockFetch(() => json(200, { games: Array.from({ length: 50 }, (_, i) => game({ id: `g${i}` })), total: 51, page: 1 }));
    const user = userEvent.setup();
    render('/live/history');
    await rows(/^past games$/i);
    expect(screen.getByText('1–50 of 51')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mock.calls.some((c) => c.url.search === '?page=2')).toBe(true));
  });

  it('says so when there are none', async () => {
    mockFetch(() => json(200, { games: [], total: 0, page: 1 }));
    render('/live/history');
    expect(await screen.findByText('No games yet')).toBeInTheDocument();
  });

  it('shows a game with its scores and how each question went', async () => {
    mockFetch(() => json(200, gameDetail()));
    render('/live/history/4821-lk3j9x');

    expect(await screen.findByRole('heading', { name: 'Game in room 4821' })).toBeInTheDocument();
    const players = await rows(/^players$/i);
    expect(players).toHaveLength(3);
    expect(within(players[0]).getByText('290')).toBeInTheDocument();
    expect(within(players[0]).getByText('Host')).toBeInTheDocument();
    expect(within(players[2]).getByText('Left')).toBeInTheDocument();
    const [question] = await rows(/^questions$/i);
    expect(within(question).getByText('What is the capital of Kenya?')).toBeInTheDocument();
    expect(screen.queryByText(/nobody got coins/i)).not.toBeInTheDocument();
  });

  it('names every pool the game combined', async () => {
    mockFetch(() => json(200, gameDetail({ game: game({ poolId: 3, poolName: 'Finals + Music', poolIds: [3, 9, 5], poolNames: ['Finals', '', 'Music'] }) })));
    render('/live/history/4821-lk3j9x');
    expect(await screen.findByText('Finals, Pool #9, Music')).toBeInTheDocument();
  });

  it('says why nobody was paid for a game that was cut short', async () => {
    mockFetch(() => json(200, gameDetail({ game: game({ ended: 'closed' }) })));
    render('/live/history/4821-lk3j9x');
    expect(await screen.findByText('Closed by staff')).toBeInTheDocument();
    expect(screen.getByText(/nobody got coins/i)).toBeInTheDocument();
  });

  it('says when there is no record of a game', async () => {
    mockFetch(() => apiError(404, 'game_not_found', 'none'));
    render('/live/history/nope');
    expect(await screen.findByText('No record of this game')).toBeInTheDocument();
  });

  it('points from a closed room to its record', async () => {
    mockFetch(() => apiError(404, 'room_not_found', 'gone'));
    render('/live/4821-lk3j9x');
    expect(await screen.findByRole('link', { name: 'See how it went' })).toHaveAttribute('href', '/live/history/4821-lk3j9x');
  });
});
