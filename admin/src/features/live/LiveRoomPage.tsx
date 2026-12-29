import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { closeRoom, getRoom, kickRoomPlayer } from '@/api/rooms';
import type { AdminRoomDetail, AdminRoomPlayer } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/feedback';
import { NoteDialog } from '@/components/NoteDialog';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError, notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { pollWhileWorking } from './LivePage';
import { progressLabel, ROOM_PHASE } from './labels';

/** A single room moves faster than the list, so it reloads a little more often. */
const ROOM_REFRESH_MS = 3000;

export function LiveRoomPage() {
  const { id = '' } = useParams<{ id: string }>();
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [closing, setClosing] = useState(false);
  const [kicking, setKicking] = useState<AdminRoomPlayer | null>(null);

  const query = useQuery({
    queryKey: ['room', id],
    queryFn: () => getRoom(id),
    enabled: id !== '',
    // A room that has closed answers 404 `room_not_found`, so polling stops there too.
    refetchInterval: (q) => pollWhileWorking(q, ROOM_REFRESH_MS),
    staleTime: 0,
  });

  const closed = useMutation({
    mutationFn: (note: string) => closeRoom(id, note),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      qc.removeQueries({ queryKey: ['room', id] });
      toast.success('Room closed');
      setClosing(false);
      void navigate('/live');
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const kicked = useMutation({
    mutationFn: ({ userId, note }: { userId: number; note: string }) => kickRoomPlayer(id, userId, note),
    onSuccess: (saved) => {
      qc.setQueryData<AdminRoomDetail>(['room', id], saved);
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      toast.success('Player removed');
      setKicking(null);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const back = (
    <p className="mb-2 text-sm">
      <Link to="/live" className="text-indigo-700 hover:underline">
        ‹ All live rooms
      </Link>
    </p>
  );

  if (query.isPending) {
    return (
      <div>
        {back}
        <PageHeader title="Live room" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError && !query.data) {
    // A room that has closed is a 404 with its own code; any other 404 means the server has no live rooms yet.
    const gone = isApiError(query.error, 'room_not_found');
    return (
      <div>
        {back}
        <PageHeader title="Live room" />
        {gone ? (
          <EmptyState title="This room has closed">
            A game that had started is kept in the history.{' '}
            <Link to={`/live/history/${encodeURIComponent(id)}`} className="text-indigo-700 hover:underline">
              See how it went
            </Link>
          </EmptyState>
        ) : (
          <ErrorBanner error={notServedYet(query.error, 'Live rooms')} onRetry={() => void query.refetch()} title="Couldn't load this room" />
        )}
      </div>
    );
  }

  const { room, players } = query.data;
  const isAdmin = me.role === 'admin';
  const host = personLabel(room.hostName, room.hostId);

  const columns: Column<AdminRoomPlayer>[] = [
    {
      key: 'player',
      header: 'Player',
      cell: (p) => (
        <span className="flex items-center gap-2">
          {personLabel(p.name, p.userId)}
          {p.host && <Badge tone="indigo">Host</Badge>}
          {!p.connected && <Badge tone="amber">Disconnected</Badge>}
        </span>
      ),
    },
    { key: 'score', header: 'Score', cell: (p) => p.score ?? '–', className: 'tabular-nums' },
    { key: 'correct', header: 'Right answers', cell: (p) => p.correct ?? '–', className: 'tabular-nums' },
    ...(isAdmin
      ? [
          {
            key: 'actions',
            header: 'Actions',
            cell: (p: AdminRoomPlayer) =>
              p.host ? null : (
                <Button size="sm" variant="danger" onClick={() => setKicking(p)}>
                  Remove
                </Button>
              ),
          },
        ]
      : []),
  ];

  return (
    <div className="mx-auto max-w-4xl">
      {back}
      <PageHeader
        title={`Room ${room.code}`}
        subtitle={
          <>
            Hosted by {host} · opened <DateTime value={room.createdAt} />
          </>
        }
      >
        <Badge tone={ROOM_PHASE[room.phase].tone}>{progressLabel(room)}</Badge>
        {isAdmin && (
          <Button variant="danger" onClick={() => setClosing(true)}>
            Close room
          </Button>
        )}
      </PageHeader>

      <DataTable
        caption="Players"
        columns={columns}
        rows={players}
        rowKey={(p) => p.userId}
        empty={<EmptyState title="Nobody is in this room" />}
      />
      <p className="mt-2 text-xs text-slate-500">
        {room.players} of {room.maxPlayers} places taken.{room.startedAt && ' Highest score first.'} This page refreshes every few seconds.
      </p>

      <NoteDialog open={closing} title="Close this room?" confirmLabel="Close room" loading={closed.isPending} onCancel={() => setClosing(false)} onConfirm={(note) => closed.mutate(note)}>
        <p>
          Room {room.code} ends now for all {room.players} players, and nobody gets coins for the game. Use this for a room that is abusive or stuck.
        </p>
      </NoteDialog>
      <NoteDialog
        open={kicking !== null}
        title="Remove this player?"
        confirmLabel="Remove player"
        loading={kicked.isPending}
        onCancel={() => setKicking(null)}
        onConfirm={(note) => kicking && kicked.mutate({ userId: kicking.userId, note })}
      >
        <p>{kicking ? personLabel(kicking.name, kicking.userId) : ''} is taken out of the room and can't rejoin it. The game goes on for everyone else.</p>
      </NoteDialog>
    </div>
  );
}
