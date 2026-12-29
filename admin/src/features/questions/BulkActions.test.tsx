import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Role } from '@/api/types';
import { CATEGORIES, makeQuestion } from '@/test/fixtures';
import { json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { QuestionsPage } from './QuestionsPage';

const BANK = [
  makeQuestion({ id: 'gen-1', status: 'draft' }),
  makeQuestion({ id: 'gen-2', status: 'in_review' }),
  makeQuestion({ id: 'gen-3', status: 'published' }),
].map((q) => ({ ...q, updatedBy: 99, openReports: 0 }));

/** Two pages: the bank above, then gen-51. */
function setup(role: Role, failed: { id: string; code: string; message: string }[] = []) {
  const api = mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/questions/bulk') {
      const ids = (call.body as { ids: string[] }).ids;
      return json(200, { done: ids.filter((id) => !failed.some((f) => f.id === id)), failed });
    }
    if (call.path === '/v1/admin/questions') {
      const second = call.url.searchParams.get('page') === '2';
      return json(200, { questions: second ? [{ ...BANK[2], id: 'gen-51' }] : BANK, total: 51, page: second ? 2 : 1 });
    }
    return json(404, { error: { code: 'not_found', message: 'no' } });
  });
  renderRoutes({ route: '/questions', routes: [{ path: '/questions', element: <QuestionsPage /> }], user: makeUser({ role }) });
  const sent = () => api.calls.filter((c) => c.path === '/v1/admin/questions/bulk').map((c) => c.body);
  return { user: userEvent.setup(), sent };
}

const bar = () => screen.getByRole('region', { name: 'Selected questions' });

describe('selecting several questions', () => {
  it('lets an admin publish the drafts and reviewed questions in a mixed selection', async () => {
    const { user, sent } = setup('admin');
    expect(await screen.findByRole('checkbox', { name: 'Select gen-1' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Selected questions' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all on this page' }));

    expect(bar()).toHaveTextContent('3 selected');
    await user.click(within(bar()).getByRole('button', { name: 'Publish (2)' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent("1 question you selected can't be changed this way");
    expect(sent()).toHaveLength(0); // nothing before confirming
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('2 questions published')).toBeInTheDocument();
    expect(sent()).toEqual([{ ids: ['gen-1', 'gen-2'], action: 'publish' }]);
    expect(screen.queryByRole('region', { name: 'Selected questions' })).not.toBeInTheDocument();
  });

  it("doesn't let an editor publish drafts", async () => {
    const { user } = setup('editor');
    await user.click(await screen.findByRole('checkbox', { name: 'Select gen-1' }));
    expect(within(bar()).getByRole('button', { name: 'Submit for review (1)' })).toBeInTheDocument();
    expect(within(bar()).queryByRole('button', { name: /Publish/ })).not.toBeInTheDocument();
  });

  it('keeps the selection while paging, and drops it when a filter changes', async () => {
    const { user, sent } = setup('admin');
    await user.click(await screen.findByRole('checkbox', { name: 'Select gen-3' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const next = await screen.findByRole('checkbox', { name: 'Select gen-51' });
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);
    await user.click(within(bar()).getByRole('button', { name: 'Retire (2)' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retire' }));
    await waitFor(() => expect(sent()).toEqual([{ ids: ['gen-3', 'gen-51'], action: 'retire' }]));

    await user.click(await screen.findByRole('checkbox', { name: 'Select gen-51' }));
    await user.click(screen.getByRole('tab', { name: /Published/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selected questions' })).not.toBeInTheDocument());
  });

  it('needs a note to send questions back, and lists the ones that failed', async () => {
    const { user, sent } = setup('admin', [{ id: 'gen-2', code: 'bad_status', message: "can't reject a question that is draft" }]);
    await user.click(await screen.findByRole('checkbox', { name: 'Select gen-2' }));
    await user.click(within(bar()).getByRole('button', { name: 'Send back to draft (1)' }));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Send back to draft' });
    expect(confirm).toBeDisabled();
    await user.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'Wrong year');
    await user.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent("gen-2: can't reject a question that is draft");
    expect(sent()).toEqual([{ ids: ['gen-2'], action: 'reject', note: 'Wrong year' }]);
  });
});
