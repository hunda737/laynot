import { Navigate, createBrowserRouter } from 'react-router';
import { LoginPage } from '@/auth/LoginPage';
import { RequireRole } from '@/auth/RequireRole';
import { DailyPage } from '@/features/daily/DailyPage';
import { PoolPage } from '@/features/pool/PoolPage';
import { QuestionEditPage, QuestionEditor } from '@/features/questions/QuestionEditor';
import { QuestionPage } from '@/features/questions/QuestionPage';
import { QuestionsPage } from '@/features/questions/QuestionsPage';
import { ReportsPage } from '@/features/reports/ReportsPage';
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
      { index: true, element: <Navigate to="/questions" replace /> },
      { path: '/questions', element: <QuestionsPage /> },
      { path: '/questions/new', element: <QuestionEditor /> },
      { path: '/questions/:id', element: <QuestionPage /> },
      { path: '/questions/:id/edit', element: <QuestionEditPage /> },
      { path: '/review', element: <QuestionsPage mode="review" /> },
      { path: '/reports', element: <ReportsPage /> },
      { path: '/daily', element: <DailyPage /> },
      { path: '/pool', element: <PoolPage /> },
      {
        path: '/users',
        element: (
          <RequireRole role="admin">
            <UsersPage />
          </RequireRole>
        ),
      },
      { path: '*', element: <Navigate to="/questions" replace /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
