import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { HealthCell, PoolHealth } from '@/api/types';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { PoolPage } from './PoolPage';

const routes = [
  { path: '/pool', element: <PoolPage /> },
  { path: '/questions/:id', element: <div>question page</div> },
];

const cell = (level: HealthCell['level'], over: Partial<HealthCell> = {}): HealthCell => ({
  level,
  servable: 30,
  activePlayers: 4,
  answersPerDayP90: 10,
  unseenP10: 200,
  runwayDays: 20,
  status: 'ok',
  ...over,
});

const HEALTH: PoolHealth = {
  runwayTargetDays: 14,
  reuseTargetDays: 90,
  windowDays: 14,
  categories: [
    {
      id: 'science',
      name: { en: 'Science', am: 'ሳይንስ' },
      hidden: false,
      playable: true,
      servable: 87,
      levels: [cell('easy', { runwayDays: 1.4, status: 'low', servable: 26 }), cell('medium'), cell('hard', { runwayDays: null, status: 'nodata' })],
    },
    {
      id: 'general',
      name: { en: 'General', am: 'አጠቃላይ' },
      hidden: false,
      playable: false,
      servable: 0,
      levels: [cell('easy', { servable: 0, status: 'empty', runwayDays: null }), cell('medium', { servable: 0, status: 'empty', runwayDays: null }), cell('hard', { servable: 0, status: 'empty', runwayDays: null })],
    },
  ],
  daily: [
    { level: 'easy', reserve: 56, perDay: 4, days: 14, status: 'short' },
    { level: 'medium', reserve: 59, perDay: 4, days: 14.75, status: 'short' },
    { level: 'hard', reserve: 10, perDay: 2, days: 5, status: 'low' },
  ],
};

describe('<PoolPage>', () => {
  it('shows where runway is short, what is empty, and how long the daily reserve lasts', async () => {
    mockFetch((call) => {
      if (call.path === '/v1/admin/pool/health') return json(200, HEALTH);
      if (call.path === '/v1/admin/questions/attention') {
        return json(200, {
          questions: [
            { id: 'sci-7', reason: 'too_easy', detail: '97% get it right first time', category: 'science', level: 'medium', text: 'What is H2O?', status: 'published' },
            { id: 'sci-9', reason: 'reported', detail: '3 open reports', category: 'science', level: 'hard', text: 'Which planet is largest?', status: 'published' },
          ],
        });
      }
      return json(404, { error: { code: 'not_found', message: 'no' } });
    });
    renderRoutes({ route: '/pool', routes, user: makeUser({ role: 'editor' }) });

    // Attention list, each linking to the question.
    expect(await screen.findByRole('link', { name: 'sci-7' })).toHaveAttribute('href', '/questions/sci-7');
    expect(screen.getByText('Too easy')).toBeInTheDocument();
    expect(screen.getByText('97% get it right first time')).toBeInTheDocument();
    expect(screen.getByText('Reported')).toBeInTheDocument();

    // The category table: a short runway is flagged, an empty category is hidden from players.
    const table = await screen.findByRole('table', { name: /questions left by category and level/i });
    const science = within(table).getByRole('row', { name: /science/i });
    expect(within(science).getByText('Refill')).toBeInTheDocument();
    expect(within(science).getByText(/1 day left for heavy players/)).toBeInTheDocument();
    expect(within(science).getByText('No players yet')).toBeInTheDocument();
    const general = within(table).getByRole('row', { name: /general/i });
    expect(within(general).getByText('Hidden from players')).toBeInTheDocument();
    expect(within(general).getAllByText('Empty')).toHaveLength(3);

    // The daily reserve says how many days of sets each level can fill.
    const reserve = screen.getByRole('table', { name: /reserved for the daily challenge/i });
    expect(within(reserve).getByText('5 days')).toBeInTheDocument();
    expect(within(reserve).getByText('Refill')).toBeInTheDocument();
    expect(within(reserve).getAllByText('Short')).toHaveLength(2);
    expect(screen.getByText(/reserve more questions for the daily challenge/i)).toBeInTheDocument();
  });

  it('says so when nothing needs attention', async () => {
    mockFetch((call) => {
      if (call.path === '/v1/admin/pool/health') return json(200, { ...HEALTH, daily: HEALTH.daily.map((d) => ({ ...d, status: 'ok' as const })) });
      return json(200, { questions: [] });
    });
    renderRoutes({ route: '/pool', routes, user: makeUser({ role: 'editor' }) });
    expect(await screen.findByText('Nothing needs attention')).toBeInTheDocument();
    expect(screen.queryByText(/reserve more questions/i)).not.toBeInTheDocument();
  });
});
