import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { listReports } from '@/api/reports';
import type { Report, ReportStatusFilter } from '@/api/types';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Select } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { userLabel } from '@/lib/format';
import { REASON_LABEL } from '../questions/QuestionPage';
import { useResolveReport } from './useResolveReport';

const FILTERS: { value: ReportStatusFilter; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'all', label: 'All' },
];
const VALID = new Set(FILTERS.map((f) => f.value));

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const rawStatus = params.get('status') ?? 'open';
  const status = (VALID.has(rawStatus as ReportStatusFilter) ? rawStatus : 'open') as ReportStatusFilter;
  const question = params.get('question') ?? '';
  const pageNum = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;

  function update(changes: Record<string, string | number | null>) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '' || (k === 'page' && v === 1) || (k === 'status' && v === 'open')) next.delete(k);
          else next.set(k, String(v));
        }
        if (!('page' in changes)) next.delete('page');
        return next;
      },
      { replace: true },
    );
  }

  const list = useQuery({
    queryKey: ['reports', { status, question, page }],
    queryFn: () => listReports({ status, question: question || undefined, page }),
  });
  const resolve = useResolveReport();
  const pendingId = resolve.isPending ? resolve.variables?.report.id : undefined;

  const columns: Column<Report>[] = [
    {
      key: 'question',
      header: 'Question',
      className: 'min-w-[16rem] max-w-md',
      cell: (r) => (
        <div>
          <Link to={`/questions/${r.questionId}`} className="font-mono text-indigo-700 hover:underline">
            {r.questionId}
          </Link>
          <p className="mt-0.5 text-slate-700">{r.questionText}</p>
        </div>
      ),
    },
    { key: 'reason', header: 'Reason', cell: (r) => <Badge tone={r.reason === 'offensive' || r.reason === 'wrong_answer' ? 'red' : 'amber'}>{REASON_LABEL[r.reason]}</Badge> },
    { key: 'note', header: 'Note', className: 'max-w-xs', cell: (r) => (r.note ? <span className="whitespace-pre-wrap">{r.note}</span> : <span className="text-slate-400">—</span>) },
    {
      key: 'reported',
      header: 'Reported',
      cell: (r) => (
        <div>
          <div>{userLabel(r.userId)}</div>
          <div className="text-xs text-slate-500">
            <DateTime value={r.createdAt} />
          </div>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      label: '',
      cell: (r) =>
        r.status === 'open' ? (
          <div className="flex gap-1.5 max-md:flex-wrap">
            <Button size="sm" variant="primary" disabled={pendingId === r.id} onClick={() => resolve.mutate({ report: r, status: 'resolved' })}>
              Resolve
            </Button>
            <Button size="sm" disabled={pendingId === r.id} onClick={() => resolve.mutate({ report: r, status: 'dismissed' })}>
              Dismiss
            </Button>
          </div>
        ) : (
          <div>
            <Badge tone={r.status === 'resolved' ? 'green' : 'slate'}>{r.status === 'resolved' ? 'Resolved' : 'Dismissed'}</Badge>
            {r.resolvedAt && (
              <div className="mt-0.5 text-xs text-slate-500">
                {r.resolvedBy ? `${userLabel(r.resolvedBy)} · ` : ''}
                <DateTime value={r.resolvedAt} />
              </div>
            )}
          </div>
        ),
    },
  ];

  return (
    <div>
      <PageHeader title="Reports" subtitle="Problems players flagged, oldest first." />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-48">
          <Select label="Status" value={status} onChange={(e) => update({ status: e.target.value })}>
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
        {question && (
          <Button onClick={() => update({ question: null })} aria-label={`Clear filter for question ${question}`}>
            Question {question} ✕
          </Button>
        )}
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load reports" />
      ) : (
        <>
          <DataTable
            caption="Reports"
            columns={columns}
            rows={list.data?.reports}
            rowKey={(r) => r.id}
            loading={list.isPending}
            rowClassName={(r) => (r.status === 'open' ? 'hover:bg-slate-50' : 'bg-slate-50/70 text-slate-500')}
            empty={<EmptyState title={status === 'open' ? 'No open reports' : 'No reports'}>{status === 'open' ? "Nothing is waiting. Nice." : 'Try a different status.'}</EmptyState>}
          />
          {list.data && <Pagination page={page} count={list.data.reports.length} onPage={(p) => update({ page: p })} />}
        </>
      )}
    </div>
  );
}
