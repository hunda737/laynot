import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { getPrizeWeek, markPaid, resettleWeek, settleWeek } from '@/api/prizes';
import type { Prize, PrizeWeek, SkippedPlayer } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { Dialog, ConfirmDialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, Notice, PageHeader } from '@/components/feedback';
import { Textarea } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { isValidDay, mondayOf } from '@/lib/eat';
import { formatBirr, formatNumber, formatWeek, userLabel } from '@/lib/format';
import { AssignPanel } from './AssignPanel';
import { ACTION_LABELS, PLACE_LABELS, REASON_LABELS, STATUS_LABELS } from './labels';

const STATUS_TONE = { awarded: 'amber', claimed: 'blue', paid: 'green' } as const;

const SKIPPED_COLUMNS: Column<SkippedPlayer>[] = [
  { key: 'rank', header: 'Rank', className: 'w-16 tabular-nums', cell: (s) => s.rank },
  { key: 'name', header: 'Player', cell: (s) => <span className="text-slate-900">{s.name || <em className="text-slate-500">no name</em>}</span> },
  { key: 'score', header: 'Score', className: 'tabular-nums', cell: (s) => formatNumber(s.score) },
  { key: 'days', header: 'Days played', className: 'tabular-nums', cell: (s) => s.daysPlayed },
  {
    key: 'why',
    header: 'Why they were skipped',
    cell: (s) => (
      <span className="flex flex-wrap gap-1">
        {s.reasons.map((r) => (
          <Badge key={r} tone="amber">
            {REASON_LABELS[r]}
          </Badge>
        ))}
      </span>
    ),
  },
];

/** One week: its winners and payouts, who was skipped and why, and everything that has happened to it. */
export function PrizeWeekPage() {
  const params = useParams<{ week: string }>();
  const requested = params.week ?? '';
  if (!isValidDay(requested)) {
    return (
      <div className="mx-auto max-w-5xl">
        <PageHeader title="Prizes" />
        <EmptyState title="That isn't a week" action={<Link to="/prizes" className="text-indigo-700 hover:underline">All weeks</Link>}>
          The address should end in a date, like 2026-11-16.
        </EmptyState>
      </div>
    );
  }
  return <WeekDetail week={mondayOf(requested)} />;
}

function WeekDetail({ week }: { week: string }) {
  const me = useCurrentUser();
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['prizes', 'week', week];
  const query = useQuery({ queryKey: key, queryFn: () => getPrizeWeek(week) });
  const data = query.data;

  const [confirm, setConfirm] = useState<'settle' | 'resettle' | null>(null);
  const [paying, setPaying] = useState<Prize | null>(null);
  const [note, setNote] = useState('');

  const onDone = (message: string) => (updated: PrizeWeek) => {
    qc.setQueryData(key, updated);
    void qc.invalidateQueries({ queryKey: ['prizes', 'weeks'] });
    toast.success(message);
  };
  const onFail = (err: unknown) => {
    toast.error(friendlyMessage(err));
    void qc.invalidateQueries({ queryKey: ['prizes'] });
  };
  const settle = useMutation({
    mutationFn: () => settleWeek(week),
    onSuccess: (v) => {
      setConfirm(null);
      onDone('Settled the week.')(v);
    },
    onError: (e) => {
      setConfirm(null);
      onFail(e);
    },
  });
  const resettle = useMutation({
    mutationFn: () => resettleWeek(week),
    onSuccess: (v) => {
      setConfirm(null);
      onDone('Worked the winners out again.')(v);
    },
    onError: (e) => {
      setConfirm(null);
      onFail(e);
    },
  });
  const pay = useMutation({
    mutationFn: (p: Prize) => markPaid(p.id, note.trim()),
    onSuccess: () => {
      setPaying(null);
      setNote('');
      void qc.invalidateQueries({ queryKey: ['prizes'] });
      toast.success('Marked as paid.');
    },
    onError: (e) => {
      setPaying(null);
      onFail(e);
    },
  });

  const anyPaid = !!data?.winners.some((w) => w.status === 'paid');

  const winnerColumns: Column<Prize>[] = [
    { key: 'place', header: 'Place', className: 'w-16', cell: (p) => <span className="font-medium text-slate-900">{PLACE_LABELS[p.place - 1] ?? p.place}</span> },
    { key: 'name', header: 'Winner', cell: (p) => <span className="text-slate-900">{p.name || userLabel(p.userId)}</span> },
    { key: 'score', header: 'Score', className: 'tabular-nums', cell: (p) => formatNumber(p.score) },
    { key: 'amount', header: 'Prize', className: 'tabular-nums', cell: (p) => <span className="font-medium text-slate-900">{formatBirr(p.amount)}</span> },
    {
      key: 'status',
      header: 'Status',
      cell: (p) => <Badge tone={STATUS_TONE[p.status]}>{STATUS_LABELS[p.status]}</Badge>,
    },
    {
      key: 'phone',
      header: 'Pay to',
      className: 'tabular-nums',
      cell: (p) => (isAdmin ? (p.claimPhone ?? <span className="text-slate-400">—</span>) : p.claimed ? 'Number given' : <span className="text-slate-400">—</span>),
    },
    {
      key: 'paid',
      header: 'Payment',
      cell: (p) =>
        p.status === 'paid' ? (
          <span className="text-sm text-slate-700">
            {p.paidByName ?? userLabel(p.paidBy)} · <DateTime value={p.paidAt} />
            {p.paidNote && <span className="block text-xs text-slate-500">{p.paidNote}</span>}
          </span>
        ) : (
          <span className="text-slate-400">—</span>
        ),
    },
  ];
  if (isAdmin) {
    winnerColumns.push({
      key: 'action',
      header: '',
      cell: (p) =>
        p.status === 'paid' ? null : (
          <Button
            size="sm"
            variant="primary"
            disabled={p.status !== 'claimed'}
            title={p.status === 'claimed' ? undefined : "The winner hasn't given a number to be paid on yet"}
            aria-label={`Mark ${p.name || userLabel(p.userId)} paid`}
            onClick={() => setPaying(p)}
          >
            Mark paid
          </Button>
        ),
    });
  }

  return (
    <div className="mx-auto max-w-5xl">
      <p className="mb-2 text-sm">
        <Link to="/prizes" className="text-indigo-700 hover:underline">
          ‹ All weeks
        </Link>
      </p>
      <PageHeader
        title={`Prizes: ${data ? formatWeek(data.weekStart, data.weekEnd) : week}`}
        subtitle={data?.sponsor ? `Funded by ${data.sponsor.name}${data.settled ? '' : ' (if rotation is left alone)'}` : undefined}
      >
        {isAdmin && data && data.final && !data.settled && (
          <Button variant="primary" onClick={() => setConfirm('settle')}>
            Settle this week
          </Button>
        )}
        {isAdmin && data?.settled && !anyPaid && <Button onClick={() => setConfirm('resettle')}>Work out the winners again</Button>}
      </PageHeader>

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} title="Couldn't load this week" />}

      {query.isPending && !query.isError && <p className="text-sm text-slate-500">Loading…</p>}

      {data && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <Badge tone={data.settled ? 'green' : data.final ? 'amber' : 'slate'}>
              {data.settled ? 'Settled' : data.final ? 'Not settled' : 'Not over yet'}
            </Badge>
            {data.settled && data.settledAt && (
              <span>
                Settled <DateTime value={data.settledAt} /> (see History for who)
              </span>
            )}
            <span>Prizes: {data.amounts.map(formatBirr).join(' · ')}</span>
          </div>

          {!data.final && <Notice>This week isn't over yet. Its winners can be settled from Monday.</Notice>}
          {data.final && !data.settled && (
            <Notice tone="info">
              This week hasn't been settled. {isAdmin ? 'Settle it above, or it settles when a player next opens their prizes.' : 'An admin can settle it, or it settles when a player next opens their prizes.'}
            </Notice>
          )}
          {anyPaid && (
            <div className="mb-4">
              <Notice>A prize in this week has been paid, so its winners are final.</Notice>
            </div>
          )}

          {isAdmin && !data.settled && <AssignPanel key={`${data.sponsor?.id ?? 'rotation'}-${data.amounts.join('-')}-${data.assigned}`} week={data} />}

          {data.settled && (
            <>
              <h2 className="mb-2 mt-4 text-sm font-semibold text-slate-900">Winners</h2>
              <DataTable
                caption="Winners"
                columns={winnerColumns}
                rows={data.winners}
                rowKey={(p) => p.id}
                empty={<EmptyState title="Nobody won this week">No eligible player finished enough days.</EmptyState>}
              />

              <h2 className="mb-2 mt-6 text-sm font-semibold text-slate-900">Skipped players</h2>
              <p className="mb-2 text-xs text-slate-500">
                Players ranked above the last winner who weren't eligible. Banned players and flagged attempts never reach the standings, so
                they aren't listed.
              </p>
              <DataTable
                caption="Skipped players"
                columns={SKIPPED_COLUMNS}
                rows={data.skipped}
                rowKey={(s) => s.userId}
                empty={<EmptyState title="Nobody was skipped">Everyone ranked above the last winner was eligible.</EmptyState>}
              />
            </>
          )}

          <h2 className="mb-2 mt-6 text-sm font-semibold text-slate-900">History</h2>
          {data.events.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing has happened to this week yet.</p>
          ) : (
            <ol aria-label="History" className="space-y-1 text-sm text-slate-700">
              {data.events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="w-40 text-slate-500">
                    <DateTime value={e.createdAt} />
                  </span>
                  <span className="font-medium text-slate-900">{ACTION_LABELS[e.action]}</span>
                  <span className="text-slate-500">by {e.actorId == null ? 'the system' : (e.actorName || userLabel(e.actorId))}</span>
                  {e.note && <span className="text-slate-600">“{e.note}”</span>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirm === 'settle'}
        title="Settle this week?"
        message="This locks in the winners from the standings now. Players will see them straight away."
        confirmLabel="Settle"
        loading={settle.isPending}
        onConfirm={() => settle.mutate()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'resettle'}
        title="Work out the winners again?"
        message="Use this when something changed after settling, such as a ban or a player declaring they are 18+. Anyone still in the top three keeps the number they gave. It can't be done once a prize is paid."
        confirmLabel="Work out again"
        loading={resettle.isPending}
        onConfirm={() => resettle.mutate()}
        onCancel={() => setConfirm(null)}
      />
      {paying && (
        <Dialog
          open
          title="Mark this prize as paid"
          dismissible={!pay.isPending}
          onClose={() => setPaying(null)}
          footer={
            <>
              <Button onClick={() => setPaying(null)} disabled={pay.isPending}>
                Cancel
              </Button>
              <Button variant="primary" loading={pay.isPending} onClick={() => pay.mutate(paying)}>
                Mark paid
              </Button>
            </>
          }
        >
          <p className="mb-3 text-sm text-slate-700">
            {formatBirr(paying.amount)} to {paying.name || userLabel(paying.userId)}
            {paying.claimPhone ? ` at ${paying.claimPhone}` : ''}. Only do this once the money has been sent: it can't be undone.
          </p>
          <Textarea
            label="Note (optional)"
            hint="For example the mobile money reference"
            value={note}
            maxLength={500}
            data-autofocus
            onChange={(e) => setNote(e.target.value)}
          />
        </Dialog>
      )}
    </div>
  );
}
