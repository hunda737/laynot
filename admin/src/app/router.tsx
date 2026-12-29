import { Navigate, createBrowserRouter } from 'react-router';
import { LoginPage } from '@/auth/LoginPage';
import { RequireRole } from '@/auth/RequireRole';
import { BroadcastsPage } from '@/features/broadcasts/BroadcastsPage';
import { CategoriesPage } from '@/features/categories/CategoriesPage';
import { DailyPage } from '@/features/daily/DailyPage';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { LeaderboardPage } from '@/features/leaderboard/LeaderboardPage';
import { DuelDetailPage } from '@/features/duels/DuelDetailPage';
import { DuelsPage } from '@/features/duels/DuelsPage';
import { LiveGamePage } from '@/features/live/LiveGamePage';
import { LiveHistoryPage } from '@/features/live/LiveHistoryPage';
import { LivePage } from '@/features/live/LivePage';
import { LiveRoomPage } from '@/features/live/LiveRoomPage';
import { LivePoolPage } from '@/features/livepools/LivePoolPage';
import { LivePoolsPage } from '@/features/livepools/LivePoolsPage';
import { LeagueDetailPage } from '@/features/leagues/LeagueDetailPage';
import { LeaguesPage } from '@/features/leagues/LeaguesPage';
import { PoolPage } from '@/features/pool/PoolPage';
import { PrizesPage } from '@/features/prizes/PrizesPage';
import { PrizeWeekPage } from '@/features/prizes/PrizeWeekPage';
import { QuestionEditPage, QuestionEditor } from '@/features/questions/QuestionEditor';
import { QuestionPage } from '@/features/questions/QuestionPage';
import { QuestionsPage } from '@/features/questions/QuestionsPage';
import { ReferralsPage } from '@/features/referrals/ReferralsPage';
import { ReportsPage } from '@/features/reports/ReportsPage';
import { SectionsPage } from '@/features/sections/SectionsPage';
import { SponsorsPage } from '@/features/sponsors/SponsorsPage';
import { UsersPage } from '@/features/users/UsersPage';
import { Layout } from './Layout';

export const routes = [
  { path: '/login', element: <LoginPage /> },
  {
    element: (
      <RequireRole role="editor">
        <Layout />
      </RequireRole>
    ),
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: '/dashboard', element: <DashboardPage /> },
      { path: '/questions', element: <QuestionsPage /> },
      { path: '/questions/new', element: <QuestionEditor /> },
      { path: '/questions/:id', element: <QuestionPage /> },
      { path: '/questions/:id/edit', element: <QuestionEditPage /> },
      { path: '/categories', element: <CategoriesPage /> },
      { path: '/review', element: <QuestionsPage mode="review" /> },
      { path: '/reports', element: <ReportsPage /> },
      { path: '/daily', element: <DailyPage /> },
      { path: '/pool', element: <PoolPage /> },
      { path: '/leaderboard', element: <LeaderboardPage /> },
      { path: '/prizes', element: <PrizesPage /> },
      { path: '/prizes/:week', element: <PrizeWeekPage /> },
      { path: '/sponsors', element: <SponsorsPage /> },
      { path: '/referrals', element: <ReferralsPage /> },
      { path: '/leagues', element: <LeaguesPage /> },
      { path: '/leagues/:id', element: <LeagueDetailPage /> },
      { path: '/duels', element: <DuelsPage /> },
      { path: '/duels/:id', element: <DuelDetailPage /> },
      { path: '/live', element: <LivePage /> },
      { path: '/live/:id', element: <LiveRoomPage /> },
      { path: '/live/history', element: <LiveHistoryPage /> },
      { path: '/live/history/:id', element: <LiveGamePage /> },
      { path: '/live-pools', element: <LivePoolsPage /> },
      { path: '/live-pools/:id', element: <LivePoolPage /> },
      {
        path: '/broadcasts',
        element: (
          <RequireRole role="admin">
            <BroadcastsPage />
          </RequireRole>
        ),
      },
      {
        path: '/sections',
        element: (
          <RequireRole role="admin">
            <SectionsPage />
          </RequireRole>
        ),
      },
      {
        path: '/users',
        element: (
          <RequireRole role="admin">
            <UsersPage />
          </RequireRole>
        ),
      },
      { path: '*', element: <Navigate to="/dashboard" replace /> },
    ],
  },
];

export const router = createBrowserRouter(routes, { basename: import.meta.env.BASE_URL });
