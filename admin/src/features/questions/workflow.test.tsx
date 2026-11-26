import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QuestionStatus, Role } from '@/api/types';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { makeQuestion } from '@/test/fixtures';
import { renderElement } from '@/test/render';
import { WorkflowActions } from './WorkflowActions';
import { availableActions, canEdit } from './workflow';

const ME = 10;
const names = (status: QuestionStatus, role: Role, updatedBy: number | null) =>
  availableActions(status, role, ME, updatedBy).map((a) => `${a.action}${a.enabled ? '' : ':disabled'}`);

describe('availableActions', () => {
  it.each<[QuestionStatus, Role, number | null, string[]]>([
    // status, role, updatedBy, expected
    ['draft', 'editor', 99, ['submit']],
    ['draft', 'editor', ME, ['submit']],
    ['draft', 'admin', ME, ['submit']],
    ['in_review', 'editor', 99, ['approve', 'reject']],
    ['in_review', 'editor', ME, ['approve:disabled', 'reject']], // the last editor can't approve
    ['in_review', 'editor', null, ['approve', 'reject']],
    ['in_review', 'admin', ME, ['approve', 'reject']], // an admin can
    ['in_review', 'admin', 99, ['approve', 'reject']],
    ['published', 'editor', 99, ['retire']],
    ['published', 'admin', 99, ['retire']],
    ['retired', 'editor', 99, ['reopen']],
    ['retired', 'admin', 99, ['reopen']],
  ])('%s as %s (updatedBy %s) shows %j', (status, role, updatedBy, expected) => {
    expect(names(status, role, updatedBy)).toEqual(expected);
  });

  it('shows nothing to a player', () => {
    for (const s of ['draft', 'in_review', 'published', 'retired'] as const) {
      expect(availableActions(s, 'player', ME, 99)).toEqual([]);
    }
  });

  it('explains why approve is disabled', () => {
    const approve = availableActions('in_review', 'editor', ME, ME).find((a) => a.action === 'approve');
    expect(approve?.enabled).toBe(false);
    expect(approve?.reason).toMatch(/someone else has to approve/i);
  });
});

describe('canEdit', () => {
  it.each<[QuestionStatus, Role, boolean]>([
    ['draft', 'editor', true],
    ['in_review', 'editor', true],
    ['published', 'editor', false], // the change would reach players immediately
    ['retired', 'editor', false],
    ['published', 'admin', true],
    ['retired', 'admin', true],
    ['draft', 'player', false],
  ])('%s as %s -> %s', (status, role, expected) => {
    expect(canEdit(status, role)).toBe(expected);
  });
});

describe('<WorkflowActions>', () => {
  it('disables Approve with an explanation for the last editor', () => {
    const q = makeQuestion({ status: 'in_review', updatedBy: ME });
    renderElement(<WorkflowActions question={q} />, { user: makeUser({ id: ME, role: 'editor' }) });
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(approve).toBeDisabled();
    expect(approve).toHaveAccessibleDescription(/someone else has to approve/i);
  });

  it('lets an admin approve their own edit', () => {
    const q = makeQuestion({ status: 'in_review', updatedBy: ME });
    renderElement(<WorkflowActions question={q} />, { user: makeUser({ id: ME, role: 'admin' }) });
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('requires a note to reject, and sends it', async () => {
    const api = mockFetch(() => json(200, makeQuestion({ status: 'draft' })));
    const user = userEvent.setup();
    const q = makeQuestion({ id: 'gen-5', status: 'in_review', updatedBy: 99 });
    renderElement(<WorkflowActions question={q} />, { user: makeUser({ id: ME, role: 'editor' }) });

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = within(screen.getByRole('dialog'));
    const confirm = dialog.getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled(); // no note yet

    await user.type(dialog.getByLabelText(/why is it being sent back/i), '  Typo in choice 2  ');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/v1/admin/questions/gen-5/reject', body: { note: 'Typo in choice 2' } });
  });

  it('asks for confirmation before retiring', async () => {
    const api = mockFetch(() => json(200, makeQuestion({ status: 'retired' })));
    const user = userEvent.setup();
    const q = makeQuestion({ id: 'gen-6', status: 'published' });
    renderElement(<WorkflowActions question={q} />, { user: makeUser({ role: 'editor' }) });

    await user.click(screen.getByRole('button', { name: 'Retire' }));
    expect(screen.getByText(/players stop seeing this question/i)).toBeInTheDocument();
    expect(api.calls).toHaveLength(0); // nothing sent yet

    await user.click(screen.getByRole('button', { name: 'Retire question' }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0].path).toBe('/v1/admin/questions/gen-6/retire');
  });

  it('closes the reject dialog with Escape without sending anything', async () => {
    const api = mockFetch(() => json(200, makeQuestion()));
    const user = userEvent.setup();
    renderElement(<WorkflowActions question={makeQuestion({ status: 'in_review', updatedBy: 99 })} />, { user: makeUser({ id: ME }) });
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
  });

  it('shows the server message when an action fails', async () => {
    mockFetch(() => apiError(409, 'bad_status', "can't submit a question that is in_review"));
    const user = userEvent.setup();
    renderElement(<WorkflowActions question={makeQuestion({ status: 'draft' })} />, { user: makeUser({ role: 'editor' }) });
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText(/can't submit a question that is in_review/)).toBeInTheDocument();
  });
});
