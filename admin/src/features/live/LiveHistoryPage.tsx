import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { listRoomGames } from '@/api/rooms';
import type { RoomGame } from '@/api/types';
import { Badge } from '@/components/Badge';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Pagination } from '@/components/Pagination';
import { notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { GAME_END } from './labels';
import { LiveTabs } from './LiveTabs';

export function LiveHistoryPage() {
  const [params, setParams] = useSearchParams();
  const pageNum = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;
  const list = useQuery({ queryKey: ['room-games', page], queryFn: () => listRoomGames(page), placeholderData: (prev) => prev, staleTime: 0 });

  const columns: Column<RoomGame>[] = [
    {
      key: 'code',
      header: 'Code',
      cell: (g) => (
        <Link to={`/live/history/${encodeURIComponent(g.id)}`} className="font-mono font-medium tracking-widest text-indigo-700 hover:underline">
          {g.code}
        </Link>
      ),
    },
    { key: 'host', header: 'Host', cell: (g) => personLabel(g.hostName, g.hostId) },
    { key: 'players', header: 'Players', cell: (g) => g.players, className: 'tabular-nums' },
    { key: 'ended', header: 'How it ended', cell: (g) => <Badge tone={GAME_END[g.ended].tone}>{GAME_END[g.ended].label}</Badge> },
    { key: 'started', header: 'Started', cell: (g) => <DateTime value={g.startedAt} /> },
  ];

  return (
    <div>
      <PageHeader title="Live rooms" subtitle="Games that have ended, the latest first. Open one to see the scores. A room closed before its game started isn't listed." />
      <LiveTabs />

      {list.isError && !list.data ? (
        <ErrorBanner error={notServedYet(list.error, 'Live room history')} onRetry={() => void list.refetch()} title="Couldn't load the history" />
      ) : (
        <>
          <DataTable
            caption="Past games"
            columns={columns}
            rows={list.data?.games}
            rowKey={(g) => g.id}
            loading={list.isPending}
            empty={<EmptyState title="No games yet">A game appears here when it ends.</EmptyState>}
          />
          {list.data && <Pagination page={page} total={list.data.total} count={list.data.games.length} onPage={(p) => setParams(p === 1 ? {} : { page: String(p) })} />}
        </>
      )}
    </div>
  );
}
