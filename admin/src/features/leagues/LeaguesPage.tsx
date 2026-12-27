import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { listLeagues } from '@/api/leagues';
import type { AdminLeague, LeagueStatus } from '@/api/types';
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

export function LeaguesPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const rawStatus = params.get('status');
  const status: LeagueStatus | undefined = rawStatus === 'open' || rawStatus === 'closed' ? rawStatus : undefined;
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
  const list = useQuery({ queryKey: ['leagues', { q, status, page }], queryFn: () => listLeagues({ q: q || undefined, status, page }), placeholderData: (prev) => prev });

  const columns: Column<AdminLeague>[] = [
    {
      key: 'name',
      header: 'League',
      cell: (l) => (
        <Link to={`/leagues/${encodeURIComponent(l.id)}`} className="font-medium text-indigo-700 hover:underline">
          {l.name}
        </Link>
      ),
    },
    { key: 'owner', header: 'Owner', cell: (l) => personLabel(l.ownerName, l.ownerId) },
    { key: 'members', header: 'Members', cell: (l) => l.memberCount, className: 'text-right tabular-nums' },
    { key: 'status', header: 'Status', cell: (l) => <Badge tone={l.status === 'open' ? 'green' : 'slate'}>{l.status === 'open' ? 'Open' : 'Closed'}</Badge> },
    { key: 'created', header: 'Created', cell: (l) => <DateTime value={l.createdAt} /> },
  ];

  return (
    <div>
      <PageHeader title="Leagues" subtitle="Private leagues players have made. Open one to see its members. Admins can remove members and close leagues." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Input label="Search" type="search" placeholder="League, owner name or user ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="w-44">
          <Select label="Status" value={status ?? ''} onChange={(e) => update({ status: e.target.value })}>
            <option value="">All</option>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
          </Select>
        </div>
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={notServedYet(list.error, 'Leagues')} onRetry={() => void list.refetch()} title="Couldn't load leagues" />
      ) : (
        <>
          <DataTable
            caption="Leagues"
            columns={columns}
            rows={list.data?.leagues}
            rowKey={(l) => l.id}
            loading={list.isPending}
            empty={<EmptyState title="No leagues found">{q || status ? 'Try different filters.' : 'Nobody has made a league yet.'}</EmptyState>}
          />
          {list.data && <Pagination page={page} count={list.data.leagues.length} onPage={(p) => update({ page: p })} />}
        </>
      )}
    </div>
  );
}
