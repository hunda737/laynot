import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { listQuestions } from '@/api/questions';
import { MAX_BULK } from '@/api/types';
import type { Difficulty, QuestionListItem, QuestionStatus } from '@/api/types';
import { Badge, DifficultyBadge, STATUS_LABEL, StatusBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { QuestionPicture } from '@/components/QuestionPicture';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { formatNumber } from '@/lib/format';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';
import { BulkActions } from './BulkActions';
import { ImportDialog } from './ImportDialog';
import { CategoryOptions } from '../categories/CategoryOptions';
import { categoryName, useCategories } from './queries';
import { WorkflowActions } from './WorkflowActions';

const TABS: { value: QuestionStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'draft', label: STATUS_LABEL.draft },
  { value: 'in_review', label: STATUS_LABEL.in_review },
  { value: 'published', label: STATUS_LABEL.published },
  { value: 'retired', label: STATUS_LABEL.retired },
];

const NONE: ReadonlyMap<string, QuestionListItem> = new Map();
const STATUSES = new Set(['draft', 'in_review', 'published', 'retired']);
const DIFFICULTIES = new Set(['easy', 'medium', 'hard']);

/** Read the filters from the URL, ignoring anything that isn't a valid value. */
function readFilters(params: URLSearchParams, mode: 'all' | 'review') {
  const status = params.get('status') ?? '';
  const difficulty = params.get('difficulty') ?? '';
  const page = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    status: (mode === 'review' ? 'in_review' : STATUSES.has(status) ? status : '') as QuestionStatus | '',
    category: params.get('category') ?? '',
    difficulty: (DIFFICULTIES.has(difficulty) ? difficulty : '') as Difficulty | '',
    daily: (params.get('daily') === 'true' || params.get('daily') === 'false' ? params.get('daily') : '') as 'true' | 'false' | '',
    q: params.get('q') ?? '',
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

export function QuestionsPage({ mode = 'all' }: { mode?: 'all' | 'review' }) {
  const review = mode === 'review';
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params, mode);
  const categories = useCategories();
  const [importing, setImporting] = useState(false);

  /** Change some filters. Anything but the page resets to page 1. */
  function update(changes: Record<string, string | number | null>) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '' || (k === 'page' && v === 1)) next.delete(k);
          else next.set(k, String(v));
        }
        if (!('page' in changes)) next.delete('page');
        return next;
      },
      { replace: true },
    );
  }

  // The search box keeps its own text and writes to the URL after a pause.
  const [search, setSearch] = useDebouncedSearch(filters.q, (q) => update({ q }));

  const list = useQuery({
    queryKey: ['questions', filters],
    queryFn: ({ signal }) => listQuestions(filters, signal),
    placeholderData: (prev) => prev,
  });

  // Each tab shows its own total, so count with every other filter applied.
  const counts = useQueries({
    queries: review
      ? []
      : TABS.map((t) => ({
          queryKey: ['question-counts', t.value, filters.category, filters.difficulty, filters.daily, filters.q],
          queryFn: () => listQuestions({ status: t.value, category: filters.category, difficulty: filters.difficulty, daily: filters.daily, q: filters.q }),
          select: (r: { total: number }) => r.total,
        })),
  });

  const rows = useMemo(() => {
    const data = list.data?.questions;
    if (!data) return undefined;
    // The review queue works oldest first. The API sorts by question order, so sort the page here.
    return review ? [...data].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt)) : data;
  }, [list.data, review]);

  // Ticked questions are kept while paging. Changing a filter or tab starts over, so nothing out of sight
  // from another list gets changed.
  const scope = JSON.stringify({ ...filters, page: 0 });
  const [picked, setPicked] = useState<{ scope: string; items: Map<string, QuestionListItem> }>({ scope, items: new Map() });
  const selected = picked.scope === scope ? picked.items : NONE;
  const loadingRows = list.isPending || list.isPlaceholderData;

  function select(questions: QuestionListItem[], on: boolean) {
    const items = new Map(selected);
    for (const q of questions) {
      if (!on) items.delete(q.id);
      else if (items.size < MAX_BULK) items.set(q.id, q);
    }
    setPicked({ scope, items });
  }

  const onPage = rows?.filter((q) => selected.has(q.id)).length ?? 0;
  const allOnPage = !!rows?.length && onPage === rows.length;

  const columns: Column<QuestionListItem>[] = [
    {
      key: 'select',
      className: 'w-8',
      label: 'Select',
      phoneHeader: 'Select all on this page',
      header: (
        <input
          type="checkbox"
          aria-label="Select all on this page"
          className="size-4 align-middle"
          checked={allOnPage}
          disabled={loadingRows || !rows?.length}
          ref={(el) => {
            if (el) el.indeterminate = onPage > 0 && !allOnPage;
          }}
          onChange={() => select(rows ?? [], !allOnPage)}
        />
      ),
      cell: (q) => (
        <input
          type="checkbox"
          aria-label={`Select ${q.id}`}
          className="size-4 align-middle"
          checked={selected.has(q.id)}
          disabled={loadingRows}
          onChange={(e) => select([q], e.target.checked)}
        />
      ),
    },
    {
      key: 'id',
      header: 'ID',
      cell: (q) => (
        <Link to={`/questions/${q.id}`} className="whitespace-nowrap font-mono text-indigo-700 hover:underline">
          {q.id}
        </Link>
      ),
    },
    {
      key: 'text',
      header: 'Question',
      className: 'min-w-[18rem] max-w-xl',
      cell: (q) => (
        <div className="flex items-start gap-3">
          <QuestionPicture picture={q.picture} size="thumb" />
          <div>
            <Link to={`/questions/${q.id}`} className="text-slate-900 hover:underline">
              {q.text.en}
            </Link>
            <div lang="am" className="mt-0.5 text-xs text-slate-500">
              {q.text.am}
            </div>
            {/* Every flag question asks the same thing, so the answer is what tells them apart. */}
            {q.picture && <div className="mt-0.5 text-xs font-medium text-slate-700">Answer: {q.choices[0].en}</div>}
          </div>
        </div>
      ),
    },
    { key: 'category', header: 'Category', cell: (q) => categoryName(categories.data, q.category) },
    { key: 'difficulty', header: 'Difficulty', cell: (q) => <DifficultyBadge difficulty={q.difficulty} /> },
    { key: 'daily', header: 'Daily', cell: (q) => (q.daily ? <Badge tone="indigo">Daily</Badge> : null) },
    {
      key: 'status',
      header: 'Status',
      cell: (q) => (
        <span className="flex flex-wrap gap-1">
          <StatusBadge status={q.status} />
          {!!q.livePools?.length && (
            <Badge tone="purple" title={`Only for live rooms: ${q.livePools.map((p) => p.name).join(', ')}`}>
              Live
            </Badge>
          )}
        </span>
      ),
    },
    {
      key: 'reports',
      header: 'Reports',
      cell: (q) =>
        q.openReports > 0 ? (
          <Link to={`/reports?status=open&question=${q.id}`}>
            <Badge tone="red" title={`${q.openReports} open report${q.openReports === 1 ? '' : 's'}`}>
              {q.openReports}
            </Badge>
          </Link>
        ) : (
          <span className="text-slate-400">0</span>
        ),
    },
    { key: 'updated', header: 'Updated', cell: (q) => <DateTime value={q.updatedAt} /> },
    ...(review ? [{ key: 'actions', header: 'Actions', label: '', cell: (q: QuestionListItem) => <WorkflowActions question={q} compact only={['approve', 'reject']} /> }] : []),
  ];

  const filtered = !!(filters.category || filters.difficulty || filters.daily || filters.q);

  return (
    <div>
      <PageHeader
        title={review ? 'Review queue' : 'Questions'}
        subtitle={review ? 'Questions waiting for a second pair of eyes, oldest first.' : undefined}
      >
        {!review && (
          <>
            <Button onClick={() => setImporting(true)}>Import CSV</Button>
            <Link to="/questions/new">
              <Button variant="primary">New question</Button>
            </Link>
          </>
        )}
      </PageHeader>
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImported={() => {
            setImporting(false);
            update({ status: 'draft' }); // the new questions are drafts
          }}
        />
      )}

      {!review && (
        <div role="tablist" aria-label="Status" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
          {TABS.map((t, i) => {
            const active = filters.status === t.value;
            const count = counts[i]?.data;
            return (
              <button
                key={t.value || 'all'}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => update({ status: t.value })}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium max-lg:min-h-11 ${active ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
              >
                {t.label}
                <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs tabular-nums text-slate-600">{count === undefined ? '…' : formatNumber(count)}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Input label="Search" type="search" placeholder="Question text or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select label="Category" value={filters.category} onChange={(e) => update({ category: e.target.value })}>
          <option value="">All categories</option>
          <CategoryOptions categories={categories.data} />
        </Select>
        <Select label="Difficulty" value={filters.difficulty} onChange={(e) => update({ difficulty: e.target.value })}>
          <option value="">All difficulties</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <Select label="Pool" value={filters.daily} onChange={(e) => update({ daily: e.target.value })}>
          <option value="">Daily and category</option>
          <option value="true">Daily reserve</option>
          <option value="false">Category only</option>
        </Select>
        {filtered && (
          <div className="flex items-end">
            <Button onClick={() => update({ category: null, difficulty: null, daily: null, q: null })}>Clear filters</Button>
          </div>
        )}
      </div>

      <BulkActions questions={[...selected.values()]} onClear={() => setPicked({ scope, items: new Map() })} />

      {list.isError && !list.data ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load questions" />
      ) : (
        // Old rows stay up while a new filter loads, so dim them to show they are about to change.
        <div aria-busy={list.isPlaceholderData} className={list.isPlaceholderData ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <DataTable
            caption={review ? 'Questions in review' : 'Questions'}
            columns={columns}
            rows={rows}
            rowKey={(q) => q.id}
            loading={list.isPending}
            empty={
              <EmptyState title={review ? 'Nothing to review' : 'No questions match'}>
                {review ? 'Submitted questions show up here.' : filtered || filters.status ? 'Try clearing a filter.' : 'Create the first question.'}
              </EmptyState>
            }
          />
          {list.isError && <p className="mt-2 text-sm text-red-600">Couldn't refresh the list. Showing the last result.</p>}
          {rows && <Pagination page={filters.page} count={rows.length} total={list.data?.total} onPage={(page) => update({ page })} />}
        </div>
      )}
    </div>
  );
}
