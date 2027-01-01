import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { deletePool, getPool, listPoolQuestions, removeFromPool, renamePool, resetPool, setPoolActive } from '@/api/livePools';
import { listQuestions } from '@/api/questions';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, Notice, Skeleton } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError } from '@/lib/errors';
import { BulkActions } from '../questions/BulkActions';
import { ImportDialog } from '../questions/ImportDialog';
import { invalidateQuestions } from '../questions/queries';
import { AddToPoolDialog } from './AddToPoolDialog';
import { NameDialog } from './NameDialog';
import { PoolQuestions } from './PoolQuestions';
import { poolWarnings, usePerGame } from './warnings';

type Asking = 'activate' | 'deactivate' | 'delete' | 'rename' | 'reset';

export function LivePoolPage() {
  const id = Number(useParams<{ id: string }>().id);
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'in' | 'add'>('in');
  const [importing, setImporting] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [adding, setAdding] = useState<{ ids: string[]; done: () => void } | null>(null);
  const pool = useQuery({ queryKey: ['live-pool', id], queryFn: () => getPool(id) });
  const perGame = usePerGame();
  const admin = useCurrentUser().role === 'admin';

  const fail = (err: unknown) => toast.error(friendlyMessage(err));
  const settled = () => {
    setAsking(null);
    invalidateQuestions(qc);
  };
  const activate = useMutation({ mutationFn: (on: boolean) => setPoolActive(id, on), onError: fail, onSettled: settled });
  const rename = useMutation({ mutationFn: (name: string) => renamePool(id, name), onError: fail, onSettled: settled });
  const reset = useMutation({
    mutationFn: () => resetPool(id),
    onSuccess: () => toast.success('Pool reset. Rooms can play all of its questions again.'),
    onError: fail,
    onSettled: settled,
  });
  const remove = useMutation({
    mutationFn: () => deletePool(id),
    onSuccess: () => {
      toast.success('Pool deleted. Its questions are general questions again.');
      void navigate('/live-pools');
    },
    onError: fail,
    onSettled: settled,
  });
  const takeOut = useMutation({
    mutationFn: ({ ids }: { ids: string[]; done: () => void }) => removeFromPool(id, ids),
    onSuccess: (r, { done }) => {
      toast.success(`${r.done.length} removed from the pool`);
      done();
    },
    onError: fail,
    onSettled: () => invalidateQuestions(qc),
  });

  if (pool.isPending) return <Skeleton className="h-40 w-full" />;
  if (pool.isError) {
    return isApiError(pool.error, 'not_found') ? (
      <EmptyState title="Pool not found" action={<Link to="/live-pools" className="text-indigo-700 hover:underline">Back to the pools</Link>}>
        It may have been deleted.
      </EmptyState>
    ) : (
      <ErrorBanner error={pool.error} onRetry={() => void pool.refetch()} title="Couldn't load this pool" />
    );
  }
  const p = pool.data;
  const warnings = poolWarnings(p, perGame);

  return (
    <div className="space-y-4">
      <div>
        <Link to="/live-pools" className="text-sm text-indigo-700 hover:underline">
          ← Live question pools
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-900">{p.name}</h1>
            {p.active && <Badge tone="green">Active</Badge>}
            <span className="text-sm text-slate-500">
              {p.usable} usable of {p.questions} · {p.levels.easy} easy, {p.levels.medium} medium, {p.levels.hard} hard
              {p.paused > 0 && ` · ${p.paused} paused: their category is hidden`}
            </span>
            <span className="text-sm font-medium text-slate-700">
              {p.left} of {p.total} left to play
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to={`/questions/new?pool=${p.id}`}>
              <Button variant="primary">New question</Button>
            </Link>
            <Button onClick={() => setImporting(true)}>Import CSV</Button>
            <Button onClick={() => setAsking(p.active ? 'deactivate' : 'activate')}>
              {p.active ? 'Deactivate' : 'Make active'}
            </Button>
            <Button onClick={() => setAsking('rename')}>Rename</Button>
            {admin && (
              <Button disabled={p.left === p.total} title={p.left === p.total ? 'Nothing has been played in this round' : undefined} onClick={() => setAsking('reset')}>
                Reset
              </Button>
            )}
            <Button variant="danger" disabled={p.active} title={p.active ? 'Deactivate it first' : undefined} onClick={() => setAsking('delete')}>
              Delete
            </Button>
          </div>
        </div>
      </div>

      {warnings.map((w) => (
        <Notice key={w} tone="warning">
          {w}
        </Notice>
      ))}

      <div role="tablist" aria-label="Questions" className="flex gap-1 border-b border-slate-200">
        {(['in', 'add'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium max-lg:min-h-11 ${tab === t ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
          >
            {t === 'in' ? 'In this pool' : 'Move from the question bank'}
          </button>
        ))}
      </div>

      {tab === 'in' ? (
        <PoolQuestions
          key="in"
          queryKey={['live-pool-questions', id]}
          load={(params) => listPoolQuestions(id, params)}
          emptyTitle="No questions here"
          emptyText="Use “New question” or “Import CSV” to write some just for this pool."
          byState
          actions={(questions, done) => (
            <BulkActions
              questions={questions}
              onClear={done}
              extra={
                <Button size="sm" variant="danger" loading={takeOut.isPending} onClick={() => takeOut.mutate({ ids: questions.map((q) => q.id), done })}>
                  Remove from pool
                </Button>
              }
            />
          )}
        />
      ) : (
        <PoolQuestions
          key="add"
          queryKey={['live-pool-questions', 'candidates', id]}
          load={(params) => listQuestions({ ...params, status: 'published', daily: 'false' })}
          blocked={(q) => (q.livePools?.some((x) => x.id === id) ? 'Added' : null)}
          emptyTitle="No questions match"
          emptyText="Only published questions that aren't reserved for the Daily Challenge can be added."
          actions={(questions, done) =>
            questions.length > 0 && (
              <div role="region" aria-label="Selected questions" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                <span className="mr-2 text-sm font-medium text-slate-900">{questions.length} selected</span>
                <Button size="sm" variant="primary" onClick={() => setAdding({ ids: questions.map((q) => q.id), done })}>
                  Move to this pool
                </Button>
              </div>
            )
          }
        />
      )}

      {importing && (
        <ImportDialog
          pool={p}
          onClose={() => setImporting(false)}
          onImported={() => {
            setImporting(false);
            setTab('in');
          }}
        />
      )}
      {adding && (
        <AddToPoolDialog
          ids={adding.ids}
          poolId={id}
          onClose={() => setAdding(null)}
          onAdded={() => {
            adding.done();
            setAdding(null);
          }}
        />
      )}
      {asking === 'activate' && (
        <ConfirmDialog
          open
          title={`Make “${p.name}” the active pool?`}
          message={
            <>
              <p>New rooms that don't choose a topic will play it. Rooms already open don't change.</p>
              {warnings.map((w) => (
                <p key={w} className="mt-2 font-medium">
                  {w}
                </p>
              ))}
            </>
          }
          confirmLabel="Make active"
          loading={activate.isPending}
          onConfirm={() => activate.mutate(true)}
          onCancel={() => setAsking(null)}
        />
      )}
      {asking === 'deactivate' && (
        <ConfirmDialog
          open
          title="Deactivate this pool?"
          message="New rooms with no topic will pick general questions. The questions stay reserved for live rooms."
          confirmLabel="Deactivate"
          loading={activate.isPending}
          onConfirm={() => activate.mutate(false)}
          onCancel={() => setAsking(null)}
        />
      )}
      {asking === 'reset' && (
        <ConfirmDialog
          open
          title={`Reset “${p.name}”?`}
          message={`All ${p.total} questions will count as not played, so ones from recent games can come up again. Other pools that share a question don't change.`}
          confirmLabel="Reset pool"
          loading={reset.isPending}
          onConfirm={() => reset.mutate()}
          onCancel={() => setAsking(null)}
        />
      )}
      {asking === 'delete' && (
        <ConfirmDialog
          open
          danger
          title={`Delete “${p.name}”?`}
          message="Its questions are not deleted. Ones in no other pool become general questions again, so players can meet them in Topic Play and duels."
          confirmLabel="Delete pool"
          loading={remove.isPending}
          onConfirm={() => remove.mutate()}
          onCancel={() => setAsking(null)}
        />
      )}
      {asking === 'rename' && (
        <NameDialog title="Rename pool" confirmLabel="Save" initial={p.name} loading={rename.isPending} onConfirm={(name) => rename.mutate(name)} onCancel={() => setAsking(null)} />
      )}
    </div>
  );
}
