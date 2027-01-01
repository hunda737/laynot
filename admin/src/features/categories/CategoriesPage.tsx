import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { deleteCategory, orderCategories, updateCategory } from '@/api/categories';
import type { Category, QuestionStatus } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge, STATUS_LABEL } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable, type Column } from '@/components/DataTable';
import { ConfirmDialog } from '@/components/Dialog';
import { ErrorBanner, PageHeader } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { invalidateQuestions, useCategories } from '../questions/queries';
import { CategoryDialog } from './CategoryDialog';
import { CategoryIcon } from './CategoryIcon';

const STATUSES: QuestionStatus[] = ['draft', 'in_review', 'published', 'retired'];

type Open = { kind: 'edit'; category?: Category } | { kind: 'hide' | 'delete'; category: Category };

/** The categories players choose from. Admins change them; editors only look. */
export function CategoriesPage() {
  const admin = useCurrentUser().role === 'admin';
  const qc = useQueryClient();
  const toast = useToast();
  const list = useCategories();
  const [open, setOpen] = useState<Open | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const moved = useRef<{ id: string; by: number } | null>(null);

  // Hiding or showing changes what every game can use: Pool health, live pools, the Daily Challenge.
  const refresh = () => {
    invalidateQuestions(qc);
    void qc.invalidateQueries({ queryKey: ['pool-health'] });
    void qc.invalidateQueries({ queryKey: ['daily'] });
    void qc.invalidateQueries({ queryKey: ['daily-schedule'] });
    void qc.invalidateQueries({ queryKey: ['daily-candidates'] });
  };
  const failed = (err: unknown) => {
    toast.error(friendlyMessage(err));
    refresh(); // someone else may have changed the list
  };
  const done = (message: string) => {
    toast.success(message);
    setOpen(null);
    refresh();
  };

  const visibility = useMutation({
    mutationFn: (c: Category) => updateCategory(c.id, { hidden: !c.hidden }),
    onSuccess: (c) => done(c.hidden ? `${c.name.en} is hidden from players` : `${c.name.en} is shown to players`),
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (c: Category) => deleteCategory(c.id),
    onSuccess: (_, c) => done(`${c.name.en} deleted`),
    onError: failed,
  });
  const order = useMutation({
    mutationFn: orderCategories,
    onSuccess: (next) => qc.setQueryData(['categories'], next),
    onError: failed,
  });

  const rows = list.data ?? [];
  const move = (c: Category, by: number) => {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(c.id);
    ids.splice(from + by, 0, ...ids.splice(from, 1));
    moved.current = { id: c.id, by };
    order.mutate(ids);
  };
  // Keep the keyboard on the row that moved, on the other arrow when it has reached an end.
  useEffect(() => {
    const m = moved.current;
    if (!m || order.isPending) return;
    moved.current = null;
    const arrow = (by: number) => table.current?.querySelector<HTMLButtonElement>(`[data-move="${m.id}:${by}"]:not(:disabled)`);
    (arrow(m.by) ?? arrow(-m.by))?.focus();
  }, [order.isPending, list.data]);

  const busy = order.isPending || visibility.isPending || remove.isPending;
  const shown = rows.filter((c) => !c.hidden).length;

  const columns: Column<Category>[] = [
    {
      key: 'name',
      header: 'Category',
      cell: (c) => (
        <div className="flex items-center gap-3">
          <CategoryIcon icon={c.icon} color={c.color} />
          <div>
            <div className="font-medium text-slate-900">{c.name.en}</div>
            <div lang="am" className="text-xs text-slate-500">
              {c.name.am}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'players',
      header: 'Players',
      cell: (c) => (
        <div className="space-y-1">
          <Badge tone={c.hidden ? 'slate' : 'green'}>{c.hidden ? 'Hidden' : 'Shown'}</Badge>
          {c.servable < c.needed && (
            <div className="text-xs text-slate-500">
              {c.servable} of {c.needed} questions needed for Topic Play
              {c.counts.published >= c.needed && <div>The others are kept for the Daily Challenge or live pools</div>}
            </div>
          )}
        </div>
      ),
    },
    ...STATUSES.map(
      (s): Column<Category> => ({
        key: s,
        header: STATUS_LABEL[s],
        className: 'tabular-nums',
        cell: (c) =>
          c.counts[s] ? (
            <Link to={`/questions?category=${encodeURIComponent(c.id)}&status=${s}`} aria-label={`${c.counts[s]} ${STATUS_LABEL[s]} in ${c.name.en}`} className="text-indigo-700 hover:underline">
              {c.counts[s]}
            </Link>
          ) : (
            0
          ),
      }),
    ),
  ];
  if (admin) {
    columns.unshift({
      key: 'order',
      header: 'Order',
      cell: (c) => {
        const at = rows.indexOf(c);
        return (
          <div className="flex">
            {[-1, 1].map((by) => (
              <Button
                key={by}
                size="sm"
                variant="ghost"
                data-move={`${c.id}:${by}`}
                aria-label={`Move ${c.name.en} ${by < 0 ? 'up' : 'down'}`}
                disabled={busy || !rows[at + by]}
                onClick={() => move(c, by)}
              >
                {by < 0 ? '↑' : '↓'}
              </Button>
            ))}
          </div>
        );
      },
    });
    columns.push({
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (c) => (
        <div className="flex justify-end gap-1.5 max-md:flex-wrap max-md:justify-start">
          <Button size="sm" disabled={busy} aria-label={`Edit ${c.name.en}`} onClick={() => setOpen({ kind: 'edit', category: c })}>
            Edit
          </Button>
          <Button
            size="sm"
            aria-label={`${c.hidden ? 'Show' : 'Hide'} ${c.name.en}`}
            disabled={busy || (!c.hidden && shown === 1)}
            title={!c.hidden && shown === 1 ? 'At least one category must stay shown' : undefined}
            onClick={() => (c.hidden ? visibility.mutate(c) : setOpen({ kind: 'hide', category: c }))}
          >
            {c.hidden ? 'Show' : 'Hide'}
          </Button>
          {!c.used && (
            <Button size="sm" variant="ghost" aria-label={`Delete ${c.name.en}`} disabled={busy || (!c.hidden && shown === 1)} onClick={() => setOpen({ kind: 'delete', category: c })}>
              Delete
            </Button>
          )}
        </div>
      ),
    });
  }

  return (
    <div>
      <PageHeader title="Categories" subtitle="In the order players see them. Players see a change the next time they open the app or go to Home.">
        {admin && (
          <Button variant="primary" onClick={() => setOpen({ kind: 'edit' })}>
            Add category
          </Button>
        )}
      </PageHeader>
      {list.isError ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load the categories" />
      ) : (
        <div ref={table}>
          <DataTable caption="Categories" columns={columns} rows={list.data} rowKey={(c) => c.id} loading={list.isPending} rowClassName={(c) => (c.hidden ? 'bg-slate-50' : '')} />
        </div>
      )}
      {open?.kind === 'edit' && (
        <CategoryDialog
          category={open.category}
          onClose={() => setOpen(null)}
          onSaved={(c) => done(open.category ? `${c.name.en} saved` : `${c.name.en} added. It is hidden until you show it.`)}
        />
      )}
      {open?.kind === 'hide' && (
        <ConfirmDialog
          open
          title={`Hide ${open.category.name.en}?`}
          message="Players won't see it, and no new game will use its questions: not Topic Play, duels, live rooms, live question pools or Daily picking. Games already started, approved Daily days, scores and history stay. You can show it again at any time."
          confirmLabel="Hide"
          loading={visibility.isPending}
          onConfirm={() => visibility.mutate(open.category)}
          onCancel={() => setOpen(null)}
        />
      )}
      {open?.kind === 'delete' && (
        <ConfirmDialog
          open
          danger
          title={`Delete ${open.category.name.en}?`}
          message="It was never used, so nothing else is lost. This can't be undone."
          confirmLabel="Delete"
          loading={remove.isPending}
          onConfirm={() => remove.mutate(open.category)}
          onCancel={() => setOpen(null)}
        />
      )}
    </div>
  );
}
