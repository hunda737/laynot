import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { closeLeague, getLeague, removeLeagueMember } from '@/api/leagues';
import type { AdminLeagueDetail, AdminLeagueMember } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, Notice, PageHeader, Skeleton } from '@/components/feedback';
import { NoteDialog } from '@/components/NoteDialog';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError, notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';

export function LeagueDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const me = useCurrentUser();
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const toast = useToast();
  const [removing, setRemoving] = useState<AdminLeagueMember | null>(null);
  const [closing, setClosing] = useState(false);

  const query = useQuery({ queryKey: ['league', id], queryFn: () => getLeague(id), enabled: id !== '' });

  const remove = useMutation({
    mutationFn: ({ userId, note }: { userId: number; note: string }) => removeLeagueMember(id, userId, note),
    onSuccess: (saved) => {
      qc.setQueryData<AdminLeagueDetail>(['league', id], saved);
      void qc.invalidateQueries({ queryKey: ['leagues'] });
      toast.success('Member removed');
      setRemoving(null);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const close = useMutation({
    mutationFn: (note: string) => closeLeague(id, note),
    onSuccess: (league) => {
      qc.setQueryData<AdminLeagueDetail>(['league', id], (old) => old && { ...old, league });
      void qc.invalidateQueries({ queryKey: ['leagues'] });
      toast.success('League closed');
      setClosing(false);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const back = (
    <p className="mb-2 text-sm">
      <Link to="/leagues" className="text-indigo-700 hover:underline">
        ‹ All leagues
      </Link>
    </p>
  );

  if (query.isPending) {
    return (
      <div>
        {back}
        <PageHeader title="League" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) {
    // A missing league is a 404 with its own code; any other 404 means the server has no leagues yet.
    const gone = isApiError(query.error, 'league_not_found');
    return (
      <div>
        {back}
        <PageHeader title="League" />
        {gone ? (
          <EmptyState title="That league doesn't exist" />
        ) : (
          <ErrorBanner error={notServedYet(query.error, 'Leagues')} onRetry={() => void query.refetch()} title="Couldn't load this league" />
        )}
      </div>
    );
  }

  const { league, members } = query.data;
  const isClosed = league.status === 'closed';

  const columns: Column<AdminLeagueMember>[] = [
    { key: 'member', header: 'Member', cell: (m) => personLabel(m.name, m.userId) },
    { key: 'role', header: 'Role', cell: (m) => <Badge tone={m.role === 'owner' ? 'indigo' : 'slate'}>{m.role === 'owner' ? 'Owner' : 'Member'}</Badge> },
    { key: 'joined', header: 'Joined', cell: (m) => <DateTime value={m.joinedAt} /> },
  ];
  if (isAdmin && !isClosed) {
    columns.push({
      key: 'actions',
      header: '',
      cell: (m) =>
        m.role === 'owner' ? null : (
          <div className="flex justify-end max-md:justify-start">
            <Button size="sm" variant="danger" aria-label={`Remove ${personLabel(m.name, m.userId)}`} onClick={() => setRemoving(m)}>
              Remove
            </Button>
          </div>
        ),
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      {back}
      <PageHeader
        title={league.name}
        subtitle={
          <>
            Owner {personLabel(league.ownerName, league.ownerId)} · created <DateTime value={league.createdAt} />
          </>
        }
      >
        <Badge tone={isClosed ? 'slate' : 'green'}>{isClosed ? 'Closed' : 'Open'}</Badge>
        {isAdmin && !isClosed && (
          <Button variant="danger" onClick={() => setClosing(true)}>
            Close league
          </Button>
        )}
      </PageHeader>

      {isClosed && (
        <div className="mb-4">
          <Notice tone="warning">
            This league was closed <DateTime value={league.closedAt} />. Nobody can join, and it no longer appears for its members.
          </Notice>
        </div>
      )}

      <DataTable caption="Members" columns={columns} rows={members} rowKey={(m) => m.userId} empty={<EmptyState title="No members" />} />

      <NoteDialog
        open={!!removing}
        title="Remove this member?"
        confirmLabel="Remove member"
        loading={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={(note) => removing && remove.mutate({ userId: removing.userId, note })}
      >
        {removing && (
          <p>
            Take {personLabel(removing.name, removing.userId)} off {league.name} and its board. They can rejoin with an invite.
          </p>
        )}
      </NoteDialog>
      <NoteDialog open={closing} title="Close this league?" confirmLabel="Close league" loading={close.isPending} onCancel={() => setClosing(false)} onConfirm={(note) => close.mutate(note)}>
        <p>
          Close {league.name} for all {league.memberCount} members. Nobody can join, and it disappears from their lists. This can't be undone from here.
        </p>
      </NoteDialog>
    </div>
  );
}
