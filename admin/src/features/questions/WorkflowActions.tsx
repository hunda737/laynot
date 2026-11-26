import { useState } from 'react';
import type { Question, WorkflowAction } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { ConfirmDialog, Dialog } from '@/components/Dialog';
import { Textarea } from '@/components/fields';
import { useTransition } from './queries';
import { availableActions } from './workflow';

interface Props {
  question: Pick<Question, 'id' | 'status' | 'updatedBy'>;
  /** Small buttons for table rows. */
  compact?: boolean;
  /** Show only these actions (the review queue shows approve and reject). */
  only?: WorkflowAction[];
  onDone?: () => void;
}

/** Only the actions that are valid for the question's status and the signed-in user's role. */
export function WorkflowActions({ question, compact, only, onDone }: Props) {
  const me = useCurrentUser();
  const [dialog, setDialog] = useState<'reject' | 'retire' | null>(null);
  const [note, setNote] = useState('');
  const mutation = useTransition(question.id, { onDone });

  let actions = availableActions(question.status, me.role, me.id, question.updatedBy);
  if (only) actions = actions.filter((a) => only.includes(a.action));
  if (actions.length === 0) return null;

  const run = (action: WorkflowAction, text?: string) => mutation.mutate({ action, note: text }, { onSuccess: () => setDialog(null) });
  const close = () => {
    setDialog(null);
    setNote('');
  };

  return (
    <div className={compact ? 'flex flex-wrap gap-1.5' : 'flex flex-wrap items-start gap-2'}>
      {actions.map((a) => {
        const reasonId = `${question.id}-${a.action}-reason`;
        const primary = a.action === 'submit' || a.action === 'approve' || a.action === 'reopen';
        return (
          <div key={a.action} className="flex flex-col items-start">
            <Button
              size={compact ? 'sm' : 'md'}
              variant={primary ? 'primary' : a.action === 'retire' ? 'danger' : 'secondary'}
              disabled={!a.enabled}
              aria-describedby={a.reason ? reasonId : undefined}
              loading={mutation.isPending && mutation.variables?.action === a.action && dialog === null}
              onClick={() => {
                if (a.action === 'reject' || a.action === 'retire') setDialog(a.action);
                else run(a.action);
              }}
            >
              {a.label}
            </Button>
            {a.reason && !compact && (
              <p id={reasonId} className="mt-1 max-w-xs text-xs text-slate-500">
                {a.reason}
              </p>
            )}
            {a.reason && compact && (
              <span id={reasonId} className="sr-only">
                {a.reason}
              </span>
            )}
          </div>
        );
      })}

      <Dialog
        open={dialog === 'reject'}
        onClose={close}
        title={`Send ${question.id} back to draft`}
        dismissible={!mutation.isPending}
        footer={
          <>
            <Button onClick={close} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button variant="danger" disabled={!note.trim()} loading={mutation.isPending} onClick={() => run('reject', note)}>
              Reject
            </Button>
          </>
        }
      >
        <Textarea label="Why is it being sent back?" hint="The editor will see this note in the history. Required." value={note} onChange={(e) => setNote(e.target.value)} />
      </Dialog>

      <ConfirmDialog
        open={dialog === 'retire'}
        title={`Retire ${question.id}?`}
        message="Players stop seeing this question. You can reopen it as a draft later."
        confirmLabel="Retire question"
        danger
        loading={mutation.isPending}
        onConfirm={() => run('retire')}
        onCancel={close}
      />
    </div>
  );
}
