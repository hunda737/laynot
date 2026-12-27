import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { listPrizeWeeks } from '@/api/prizes';
import type { PrizeWeekSummary } from '@/api/types';
import { Badge } from '@/components/Badge';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { EmptyState, ErrorBanner, Notice, PageHeader } from '@/components/feedback';
import { formatBirr, formatWeek } from '@/lib/format';

function StatusBadge({ week }: { week: PrizeWeekSummary }) {
  if (week.settled) return <Badge tone="green">Settled</Badge>;
  if (week.final) return <Badge tone="amber">Needs settling</Badge>;
  return <Badge tone="slate">Not over yet</Badge>;
}

const COLUMNS: Column<PrizeWeekSummary>[] = [
  {
    key: 'week',
    header: 'Week',
    cell: (w) => (
      <Link to={`/prizes/${w.weekStart}`} className="font-medium text-indigo-700 hover:underline">
        {formatWeek(w.weekStart, w.weekEnd)}
      </Link>
    ),
  },
  { key: 'status', header: 'Status', cell: (w) => <StatusBadge week={w} /> },
  { key: 'sponsor', header: 'Sponsor', cell: (w) => w.sponsorName ?? <span className="text-slate-400">—</span> },
  { key: 'winners', header: 'Winners', className: 'tabular-nums', cell: (w) => (w.settled ? w.winners : '—') },
  { key: 'claimed', header: 'Gave a number', className: 'tabular-nums', cell: (w) => (w.settled ? `${w.claimed} of ${w.winners}` : '—') },
  { key: 'paid', header: 'Paid', className: 'tabular-nums', cell: (w) => (w.settled ? `${w.paid} of ${w.winners}` : '—') },
  { key: 'total', header: 'Total prizes', className: 'tabular-nums', cell: (w) => (w.settled ? formatBirr(w.totalAmount) : '—') },
];

/** Every week's prizes: which are settled, how far the payouts have got, and the weeks still waiting to be settled. */
export function PrizesPage() {
  const weeks = useQuery({ queryKey: ['prizes', 'weeks'], queryFn: listPrizeWeeks });
  const rows = weeks.data?.weeks;
  const waiting = rows?.filter((w) => w.final && !w.settled).length ?? 0;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Prizes"
        subtitle="The top three eligible players of each week win. Payouts are made by hand: record them here once the money is sent."
      />

      {weeks.isError ? (
        <ErrorBanner error={weeks.error} onRetry={() => void weeks.refetch()} title="Couldn't load the prize weeks" />
      ) : (
        <>
          {waiting > 0 && (
            <div className="mb-4">
              <Notice tone="info" title={waiting === 1 ? '1 finished week is not settled' : `${waiting} finished weeks are not settled`}>
                A week settles the first time a player opens their prizes after it ends. Open it here to settle it yourself and see who was
                skipped.
              </Notice>
            </div>
          )}
          <DataTable
            caption="Prize weeks"
            columns={COLUMNS}
            rows={rows}
            loading={weeks.isPending}
            rowKey={(w) => w.weekStart}
            empty={<EmptyState title="No weeks yet">Weeks appear here once the first Daily Challenge week is over.</EmptyState>}
          />
        </>
      )}
    </div>
  );
}
