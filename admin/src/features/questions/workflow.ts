import type { BulkAction, Question, QuestionStatus, Role, WorkflowAction } from '@/api/types';

// These rules match the table in PROMPT.md section 4 and backend/internal/question/service.go.
// The server is the authority and checks again. This only decides what to show.

export interface ActionState {
  action: WorkflowAction;
  label: string;
  enabled: boolean;
  /** Why the action is disabled. */
  reason?: string;
}

const LABEL: Record<WorkflowAction, string> = {
  submit: 'Submit for review',
  approve: 'Approve',
  reject: 'Reject',
  retire: 'Retire',
  reopen: 'Reopen as draft',
};

export const ACTION_DONE: Record<WorkflowAction, string> = {
  submit: 'Submitted for review',
  approve: 'Approved and published',
  reject: 'Sent back to draft',
  retire: 'Retired',
  reopen: 'Reopened as a draft',
};

export const isStaffRole = (role: Role) => role === 'editor' || role === 'admin';

export function availableActions(status: QuestionStatus, role: Role, meId: number, updatedBy: number | null): ActionState[] {
  if (!isStaffRole(role)) return [];
  const a = (action: WorkflowAction, enabled = true, reason?: string): ActionState => ({ action, label: LABEL[action], enabled, reason });
  switch (status) {
    case 'draft':
      return [a('submit')];
    case 'in_review': {
      // Two people see every question before it goes live, unless an admin approves.
      const blocked = role !== 'admin' && updatedBy !== null && updatedBy === meId;
      return [
        a('approve', !blocked, blocked ? 'You made the last edit, so someone else has to approve this question.' : undefined),
        a('reject'),
      ];
    }
    case 'published':
      return [a('retire')];
    case 'retired':
      return [a('reopen')];
  }
}

/** Whether a bulk action would work on this question. Matches Bulk in backend/internal/question/service.go. */
export function canBulk(action: BulkAction, q: Pick<Question, 'status' | 'updatedBy'>, role: Role, meId: number): boolean {
  if (action === 'publish' && q.status === 'draft') return role === 'admin';
  const single: WorkflowAction = action === 'publish' ? 'approve' : action;
  return availableActions(q.status, role, meId, q.updatedBy).some((a) => a.action === single && a.enabled);
}

/** Editors change drafts and questions in review. Published and retired ones need an admin. */
export function canEdit(status: QuestionStatus, role: Role): boolean {
  if (!isStaffRole(role)) return false;
  if (status === 'published' || status === 'retired') return role === 'admin';
  return true;
}

export function readOnlyReason(status: QuestionStatus): string {
  return `This question is ${status}, so only an admin can change it. Edits to a published question reach players straight away.`;
}
