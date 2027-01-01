import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { getDuel, voidDuel } from '@/api/duels';
import type { AdminDuelDetail, DuelAnswerRow } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { CARDS } from '@/components/cards';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, Notice, PageHeader, Skeleton } from '@/components/feedback';
import { NoteDialog } from '@/components/NoteDialog';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError, notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { scoreLine } from './DuelsPage';
import { DUEL_STATUS, MARK_LABEL } from './labels';
import { topicName, useCategories } from '@/features/questions/queries';

export function DuelDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const [voiding, setVoiding] = useState(false);
  const categories = useCategories();

  const query = useQuery({ queryKey: ['duel', id], queryFn: () => getDuel(id), enabled: id !== '' });

  const voided = useMutation({
    mutationFn: (note: string) => voidDuel(id, note),
    onSuccess: (saved) => {
      qc.setQueryData<AdminDuelDetail>(['duel', id], saved);
      void qc.invalidateQueries({ queryKey: ['duels'] });
      toast.success('Duel voided');
      setVoiding(false);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const back = (
    <p className="mb-2 text-sm">
      <Link to="/duels" className="text-indigo-700 hover:underline">
        ‹ All duels
      </Link>
    </p>
  );

  if (query.isPending) {
    return (
      <div>
        {back}
        <PageHeader title="Duel" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) {
    // A missing duel is a 404 with its own code; any other 404 means the server has no duels yet.
    const gone = isApiError(query.error, 'duel_not_found');
    return (
      <div>
        {back}
        <PageHeader title="Duel" />
        {gone ? <EmptyState title="That duel doesn't exist" /> : <ErrorBanner error={notServedYet(query.error, 'Duels')} onRetry={() => void query.refetch()} title="Couldn't load this duel" />}
      </div>
    );
  }

  const { duel, questions, challengerAnswers, opponentAnswers, voidNote } = query.data;
  const challenger = personLabel(duel.challengerName, duel.challengerId);
  const opponent = duel.opponentId === null ? 'Nobody yet' : personLabel(duel.opponentName, duel.opponentId);
  const winner =
    duel.status !== 'finished' ? null : duel.winnerId === null ? 'Draw' : duel.winnerId === duel.challengerId ? challenger : opponent;
  const canVoid = me.role === 'admin' && duel.status !== 'voided';

  return (
    <div className="mx-auto max-w-4xl">
      {back}
      <PageHeader
        title={`${challenger} vs ${duel.opponentId === null ? 'anyone' : opponent}`}
        subtitle={
          <>
            {topicName(categories.data, duel.category)} · {duel.level} · started <DateTime value={duel.createdAt} />
          </>
        }
      >
        <Badge tone={DUEL_STATUS[duel.status].tone}>{DUEL_STATUS[duel.status].label}</Badge>
        {canVoid && (
          <Button variant="danger" onClick={() => setVoiding(true)}>
            Void duel
          </Button>
        )}
      </PageHeader>

      {duel.status === 'voided' && (
        <div className="mb-4">
          <Notice tone="warning" title="This duel was voided">
            {voidNote ?? 'No reason was recorded.'} Coins it paid were taken back.
          </Notice>
        </div>
      )}

      <dl className="mb-5 grid grid-cols-3 gap-3 max-sm:grid-cols-1">
        <Tile label="Score" value={scoreLine(duel)} />
        <Tile label="Result" value={winner ?? '—'} />
        <Tile label="Finished" value={duel.finishedAt ? <DateTime value={duel.finishedAt} /> : '—'} />
      </dl>

      <table role="table" className={`min-w-full overflow-hidden rounded-lg border border-slate-200 bg-white text-sm max-md:relative ${CARDS.table}`} aria-label="Answers">
        <thead role="rowgroup" className="max-md:block bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr role="row">
            <th role="columnheader" scope="col" className={`px-3 py-2.5 ${CARDS.th}`}>
              Question
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2.5 ${CARDS.th}`}>
              {challenger}
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2.5 ${CARDS.th}`}>
              {opponent}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className={`divide-y divide-slate-100 ${CARDS.body}`}>
          {questions.map((qid, i) => (
            <tr key={`${qid}-${i}`} role="row" className={CARDS.row}>
              <td role="cell" className="px-3 py-2 font-mono text-xs text-slate-600 max-md:block max-md:px-0 max-md:py-1">
                {i + 1}. {qid}
              </td>
              <td role="cell" data-label={challenger} className={`px-3 py-2 ${CARDS.cell}`}>
                <Answer row={challengerAnswers?.[i]} />
              </td>
              <td role="cell" data-label={opponent} className={`px-3 py-2 ${CARDS.cell}`}>
                <Answer row={opponentAnswers?.[i]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <NoteDialog open={voiding} title="Void this duel?" confirmLabel="Void duel" loading={voided.isPending} onCancel={() => setVoiding(false)} onConfirm={(note) => voided.mutate(note)}>
        <p>
          Cancel the duel between {challenger} and {opponent}. Any coins it paid are taken back, and neither player gets credit for it. This can't be undone from here.
        </p>
      </NoteDialog>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
    </div>
  );
}

function Answer({ row }: { row: DuelAnswerRow | undefined }) {
  if (!row) return <span className="text-slate-400">Not played</span>;
  return (
    <span className="flex items-center gap-2 max-md:flex-wrap">
      <Badge tone={row.mark === 'correct' ? 'green' : row.mark === 'wrong' ? 'red' : 'slate'}>{MARK_LABEL[row.mark]}</Badge>
      <span className="tabular-nums text-slate-700">{row.points}</span>
    </span>
  );
}
