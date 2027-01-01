import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { listRooms } from '@/api/rooms';
import type { AdminRoom } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, Notice, PageHeader } from '@/components/feedback';
import { notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { EventPanel, useEventRoom } from './EventPanel';
import { progressLabel, ROOM_PHASE } from './labels';
import { LiveTabs } from './LiveTabs';
import { RoomSettingsPanel } from './RoomSettingsPanel';

/** How often the list of open rooms reloads. Rooms open and close within minutes, so a static list would mislead. */
export const ROOMS_REFRESH_MS = 5000;

/**
 * Whether to poll again. Not when the first load failed: a server that has no Live Room endpoints
 * answers 404 every time, and asking every few seconds forever would only add noise.
 */
export function pollWhileWorking(query: { state: { status: string; data: unknown } }, every: number): number | false {
  return query.state.status === 'error' && !query.state.data ? false : every;
}

export function LivePage() {
  // The only page that refreshes itself. TanStack Query does not poll a hidden tab by default.
  const list = useQuery({
    queryKey: ['rooms'],
    queryFn: listRooms,
    refetchInterval: (query) => pollWhileWorking(query, ROOMS_REFRESH_MS),
    staleTime: 0,
  });

  const me = useCurrentUser();
  const { event, change } = useEventRoom();

  const columns: Column<AdminRoom>[] = [
    {
      key: 'code',
      header: 'Code',
      cell: (r) => (
        <Link to={`/live/${encodeURIComponent(r.id)}`} className="font-mono font-medium tracking-widest text-indigo-700 hover:underline">
          {r.code}
        </Link>
      ),
    },
    { key: 'host', header: 'Host', cell: (r) => personLabel(r.hostName, r.hostId) },
    { key: 'players', header: 'Players', cell: (r) => `${r.players} / ${r.maxPlayers}`, className: 'tabular-nums' },
    {
      key: 'phase',
      header: 'Stage',
      cell: (r) => (
        <span className="flex items-center gap-2 max-md:flex-wrap">
          <Badge tone={ROOM_PHASE[r.phase].tone}>{ROOM_PHASE[r.phase].label}</Badge>
          {r.phase !== 'lobby' && r.phase !== 'final' && <span className="text-xs text-slate-500">{progressLabel(r)}</span>}
          {event?.gameId === r.id && <Badge tone="indigo">Event room</Badge>}
        </span>
      ),
    },
    { key: 'created', header: 'Opened', cell: (r) => <DateTime value={r.createdAt} /> },
    ...(event && me.role === 'admin'
      ? [
          {
            key: 'event',
            header: 'Event',
            cell: (r: AdminRoom) =>
              event.gameId === r.id || r.phase === 'final' ? null : (
                <Button size="sm" loading={change.isPending && change.variables === r.id} disabled={change.isPending} onClick={() => change.mutate(r.id)}>
                  Make event room
                </Button>
              ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader title="Live rooms" subtitle="Rooms that are open now. This list refreshes every few seconds. Open one to see its players. Admins can close a room or remove a player." />
      <LiveTabs />
      {event && <EventPanel event={event} rooms={list.data?.rooms} change={change} />}
      <RoomSettingsPanel />

      {list.isError && !list.data ? (
        <ErrorBanner error={notServedYet(list.error, 'Live rooms')} onRetry={() => void list.refetch()} title="Couldn't load live rooms" />
      ) : (
        <>
          {list.isError && (
            <div className="mb-3">
              <Notice tone="warning">Couldn't refresh. Showing the last list we got.</Notice>
            </div>
          )}
          <DataTable
            caption="Live rooms"
            columns={columns}
            rows={list.data?.rooms}
            rowKey={(r) => r.id}
            loading={list.isPending}
            empty={<EmptyState title="No rooms are open">Rooms appear here while players are in them.</EmptyState>}
          />
        </>
      )}
    </div>
  );
}
