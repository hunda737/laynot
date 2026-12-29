import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { listDuels } from '@/api/duels';
import type { AdminDuel, DuelStatus } from '@/api/types';
import { Badge } from '@/components/Badge';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';
import { DUEL_STATUS, STATUS_FILTERS } from './labels';
import { topicName, useCategories } from '@/features/questions/queries';

const STATUS_VALUES = new Set<string>(Object.keys(DUEL_STATUS));

/** "620 – 480", with a dash for a player who hasn't played. */
export function scoreLine(d: Pick<AdminDuel, 'challengerScore' | 'opponentScore'>): string {
  return `${d.challengerScore ?? '–'} – ${d.opponentScore ?? '–'}`;
}

export function DuelsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const rawStatus = params.get('status') ?? '';
  const status = STATUS_VALUES.has(rawStatus) ? (rawStatus as DuelStatus) : undefined;
  const pageNum = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;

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

  const [search, setSearch] = useDebouncedSearch(q, (value) => update({ q: value }));
  const list = useQuery({ queryKey: ['duels', { q, status, page }], queryFn: () => listDuels({ q: q || undefined, status, page }), placeholderData: (prev) => prev });

  const categories = useCategories();
  const columns: Column<AdminDuel>[] = [
    {
      key: 'players',
      header: 'Players',
      cell: (d) => (
        <Link to={`/duels/${encodeURIComponent(d.id)}`} className="font-medium text-indigo-700 hover:underline">
          {personLabel(d.challengerName, d.challengerId)} vs {d.opponentId === null ? 'anyone' : personLabel(d.opponentName, d.opponentId)}
        </Link>
      ),
    },
    { key: 'topic', header: 'Topic', cell: (d) => topicName(categories.data, d.category) },
    { key: 'score', header: 'Score', cell: (d) => scoreLine(d), className: 'tabular-nums' },
    { key: 'status', header: 'Status', cell: (d) => <Badge tone={DUEL_STATUS[d.status].tone}>{DUEL_STATUS[d.status].label}</Badge> },
    { key: 'created', header: 'Started', cell: (d) => <DateTime value={d.createdAt} /> },
  ];

  return (
    <div>
      <PageHeader title="Duels" subtitle="Friend duels between players. Open one to see both players' answers. Admins can void a duel." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Input label="Search" type="search" placeholder="Player name or user ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="w-52">
          <Select label="Status" value={status ?? ''} onChange={(e) => update({ status: e.target.value })}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={notServedYet(list.error, 'Duels')} onRetry={() => void list.refetch()} title="Couldn't load duels" />
      ) : (
        <>
          <DataTable
            caption="Duels"
            columns={columns}
            rows={list.data?.duels}
            rowKey={(d) => d.id}
            loading={list.isPending}
            empty={<EmptyState title="No duels found">{q || status ? 'Try different filters.' : 'Nobody has started a duel yet.'}</EmptyState>}
          />
          {list.data && <Pagination page={page} count={list.data.duels.length} onPage={(p) => update({ page: p })} />}
        </>
      )}
    </div>
  );
}
