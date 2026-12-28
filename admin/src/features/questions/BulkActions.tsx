import { useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { bulkQuestions } from '@/api/questions';
import type { BulkAction, BulkResult, QuestionListItem } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/Dialog';
import { NoteDialog } from '@/components/NoteDialog';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { AddToPoolDialog } from '../livepools/AddToPoolDialog';
import { invalidateQuestions } from './queries';
import { canBulk } from './workflow';

const ACTIONS: { action: BulkAction; label: string; done: string; effect: string }[] = [
  { action: 'submit', label: 'Submit for review', done: 'submitted for review', effect: 'They go to the review queue.' },
  { action: 'publish', label: 'Publish', done: 'published', effect: 'They go live straight away. Daily ones wait until they are used in a Daily Challenge.' },
  { action: 'reject', label: 'Send back to draft', done: 'sent back to draft', effect: 'The editors will see this note in the history of each question.' },
  { action: 'retire', label: 'Retire', done: 'retired', effect: 'Players stop seeing these questions. You can reopen them as drafts later.' },
  { action: 'reopen', label: 'Reopen as draft', done: 'reopened as drafts', effect: 'They become drafts again and need publishing before players see them.' },
];

const count = (n: number) => `${n} question${n === 1 ? '' : 's'}`;

/** The bar above the list: what can be done to the ticked questions, and what couldn't be done last time. */
export function BulkActions({ questions, onClear, extra }: { questions: QuestionListItem[]; onClear: () => void; /** Shown in place of "Add to live pool". */ extra?: ReactNode }) {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState<BulkAction | null>(null);
  const [failed, setFailed] = useState<BulkResult['failed']>([]);
  const [pooling, setPooling] = useState<string[] | null>(null);

  const mutation = useMutation({
    mutationFn: ({ action, ids, note }: { action: BulkAction; ids: string[]; note?: string }) => bulkQuestions(ids, action, note),
    onSuccess: (result, { action }) => {
      const label = ACTIONS.find((a) => a.action === action)?.done;
      if (result.done.length > 0) toast.success(`${count(result.done.length)} ${label}`);
      setFailed(result.failed);
      onClear();
    },
    onError: (err) => toast.error(friendlyMessage(err)),
    onSettled: () => {
      setAsking(null);
      // Even a failed request may have changed some of them.
      invalidateQuestions(qc);
    },
  });

  const choices = ACTIONS.map((a) => ({ ...a, ids: questions.filter((q) => canBulk(a.action, q, me.role, me.id)).map((q) => q.id) })).filter((a) => a.ids.length > 0);
  const current = choices.find((a) => a.action === asking);
  const skipped = current ? questions.length - current.ids.length : 0;
  const message = current && (
    <>
      <p>{current.effect}</p>
      {skipped > 0 && <p className="mt-2">{count(skipped)} you selected can't be changed this way and will stay as {skipped === 1 ? 'it is' : 'they are'}.</p>}
    </>
  );
  const run = (note?: string) => current && mutation.mutate({ action: current.action, ids: current.ids, note });

  return (
    <>
      {failed.length > 0 && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium">{count(failed.length)} couldn't be changed</p>
            <Button size="sm" onClick={() => setFailed([])}>
              Dismiss
            </Button>
          </div>
          <ul className="mt-1 max-h-40 overflow-y-auto">
            {failed.map((f) => (
              <li key={f.id}>
                <span className="font-mono">{f.id}</span>: {f.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {questions.length > 0 && (
        <div role="region" aria-label="Selected questions" className="sticky top-0 z-10 mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm">
          <span className="mr-2 text-sm font-medium text-slate-900">{questions.length} selected</span>
          {choices.map((a) => (
            <Button key={a.action} size="sm" variant={a.action === 'publish' ? 'primary' : a.action === 'retire' ? 'danger' : 'secondary'} onClick={() => setAsking(a.action)}>
              {a.label} ({a.ids.length})
            </Button>
          ))}
          {extra ?? (
            <Button size="sm" onClick={() => setPooling(questions.map((q) => q.id))}>
              Add to live pool
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClear}>
            Clear selection
          </Button>
        </div>
      )}

      {pooling && (
        <AddToPoolDialog
          ids={pooling}
          onClose={() => setPooling(null)}
          onAdded={() => {
            setPooling(null);
            onClear();
          }}
        />
      )}

      {current && current.action !== 'reject' && (
        <ConfirmDialog
          open
          title={`${current.label}: ${count(current.ids.length)}?`}
          message={message}
          confirmLabel={current.label}
          danger={current.action === 'retire'}
          loading={mutation.isPending}
          onConfirm={() => run()}
          onCancel={() => setAsking(null)}
        />
      )}
      {current?.action === 'reject' && (
        <NoteDialog open title={`${current.label}: ${count(current.ids.length)}?`} confirmLabel={current.label} loading={mutation.isPending} onConfirm={run} onCancel={() => setAsking(null)}>
          {message}
        </NoteDialog>
      )}
    </>
  );
}
