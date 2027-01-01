import { useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { MAX_BULK } from '@/api/types';
import type { Difficulty, QuestionList, QuestionListItem, QuestionListParams, QuestionStatus } from '@/api/types';
import { Badge, DifficultyBadge, STATUS_LABEL, StatusBadge } from '@/components/Badge';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { EmptyState, ErrorBanner } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { QuestionPicture } from '@/components/QuestionPicture';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';
import { CategoryOptions } from '../categories/CategoryOptions';
import { categoryName, useCategories } from '../questions/queries';

interface Props {
  queryKey: unknown[];
  load: (params: QuestionListParams) => Promise<QuestionList>;
  /** Questions that are shown but can't be ticked, such as ones already added. */
  blocked?: (q: QuestionListItem) => string | null;
  /** Offer a filter by state, for a list that isn't one state already. */
  byState?: boolean;
  /** What can be done to the ticked questions, shown above the list. `done` clears the ticks. */
  actions: (questions: QuestionListItem[], done: () => void) => ReactNode;
  emptyTitle: string;
  emptyText: string;
}

/** A searchable, filterable list of questions that several can be ticked in. */
export function PoolQuestions({ queryKey, load, blocked, byState, actions, emptyTitle, emptyText }: Props) {
  const categories = useCategories();
  const [filters, setFilters] = useState<{ q: string; category: string; difficulty: Difficulty | ''; status?: QuestionStatus | ''; page: number }>({ q: '', category: '', difficulty: '', page: 1 });
  const [picked, setPicked] = useState<ReadonlyMap<string, QuestionListItem>>(new Map());
  /** A different filter starts the ticks over, so nothing out of sight gets changed. */
  const filter = (changes: Partial<typeof filters>) => {
    setFilters((f) => ({ ...f, page: 1, ...changes }));
    if (!('page' in changes)) setPicked(new Map());
  };
  const [search, setSearch] = useDebouncedSearch(filters.q, (q) => filter({ q }));
  const list = useQuery({ queryKey: [...queryKey, filters], queryFn: () => load(filters), placeholderData: (prev) => prev });
  const rows = list.data?.questions;

  const select = (questions: QuestionListItem[], on: boolean) => {
    const next = new Map(picked);
    for (const q of questions) {
      if (!on) next.delete(q.id);
      else if (next.size < MAX_BULK && !blocked?.(q)) next.set(q.id, q);
    }
    setPicked(next);
  };
  const open = rows?.filter((q) => !blocked?.(q)) ?? [];
  const allOnPage = open.length > 0 && open.every((q) => picked.has(q.id));

  const columns: Column<QuestionListItem>[] = [
    {
      key: 'select',
      className: 'w-8',
      label: 'Select',
      phoneHeader: 'Select all on this page',
      header: <input type="checkbox" aria-label="Select all on this page" className="size-4 align-middle" checked={allOnPage} disabled={open.length === 0} onChange={() => select(open, !allOnPage)} />,
      cell: (q) => (
        <input type="checkbox" aria-label={`Select ${q.id}`} className="size-4 align-middle" checked={picked.has(q.id)} disabled={!!blocked?.(q)} onChange={(e) => select([q], e.target.checked)} />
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
      className: 'min-w-[16rem] max-w-xl',
      cell: (q) => (
        <div>
          {q.picture && (
            <div className="mb-1 flex items-center gap-2 text-xs font-medium text-slate-700">
              <QuestionPicture picture={q.picture} size="thumb" />
              Answer: {q.choices[0].en}
            </div>
          )}
          <span className="text-slate-900">{q.text.en}</span>
          <div lang="am" className="mt-0.5 text-xs text-slate-500">
            {q.text.am}
          </div>
        </div>
      ),
    },
    { key: 'category', header: 'Category', cell: (q) => categoryName(categories.data, q.category) },
    { key: 'difficulty', header: 'Difficulty', cell: (q) => <DifficultyBadge difficulty={q.difficulty} /> },
    {
      key: 'state',
      header: 'State',
      cell: (q) => {
        const why = blocked?.(q);
        return why ? <Badge tone="purple">{why}</Badge> : <StatusBadge status={q.status} />;
      },
    },
  ];

  return (
    <div>
      <div className={`mb-3 grid grid-cols-1 gap-3 ${byState ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
        <Input label="Search" type="search" placeholder="Question text or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select label="Category" value={filters.category} onChange={(e) => filter({ category: e.target.value })}>
          <option value="">All categories</option>
          <CategoryOptions categories={categories.data} />
        </Select>
        <Select label="Difficulty" value={filters.difficulty} onChange={(e) => filter({ difficulty: e.target.value as Difficulty | '' })}>
          <option value="">All difficulties</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        {byState && (
          <Select label="State" value={filters.status ?? ''} onChange={(e) => filter({ status: e.target.value as QuestionStatus | '' })}>
            <option value="">All states</option>
            {(Object.keys(STATUS_LABEL) as QuestionStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        )}
      </div>
      {actions([...picked.values()], () => setPicked(new Map()))}
      {list.isError && !list.data ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load questions" />
      ) : (
        <>
          <DataTable caption="Questions" columns={columns} rows={rows} rowKey={(q) => q.id} loading={list.isPending} empty={<EmptyState title={emptyTitle}>{emptyText}</EmptyState>} />
          {rows && <Pagination page={filters.page} count={rows.length} total={list.data?.total} onPage={(page) => filter({ page })} />}
        </>
      )}
    </div>
  );
}
