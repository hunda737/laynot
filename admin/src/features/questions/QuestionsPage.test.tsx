import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CATEGORIES, makeQuestion } from '@/test/fixtures';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { QuestionsPage } from './QuestionsPage';

const routes = [{ path: '/questions', element: <QuestionsPage /> }];

function server() {
  return mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/questions') {
      const daily = call.url.searchParams.get('daily');
      const questions = [makeQuestion({ id: 'gen-1', daily: true }), makeQuestion({ id: 'gen-2', daily: false })]
        .filter((q) => daily === null || String(q.daily) === daily)
        .map((q) => ({ ...q, openReports: 0 }));
      return json(200, { questions, total: questions.length, page: 1 });
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  });
}

describe('<QuestionsPage> pool filter', () => {
  it('shows only the Daily Challenge reserve, or only category questions, when asked', async () => {
    const api = server();
    const user = userEvent.setup();
    renderRoutes({ route: '/questions', routes, user: makeUser({ role: 'editor' }) });

    expect(await screen.findByRole('link', { name: 'gen-2' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'gen-1' })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Pool'), 'true');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'gen-2' })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'gen-1' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === '/v1/admin/questions' && c.url.searchParams.get('daily') === 'true')).toBe(true);

    await user.selectOptions(screen.getByLabelText('Pool'), 'false');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'gen-1' })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'gen-2' })).toBeInTheDocument();

    // Clearing filters brings everything back.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'gen-1' })).toBeInTheDocument();
  });
});
