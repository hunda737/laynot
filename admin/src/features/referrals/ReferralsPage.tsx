import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { flagReferral, listReferrals, revokeReferral } from '@/api/referrals';
import type { AdminReferral, ReferralList, ReferralStats, ReferralStatus } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { Dialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Select, Textarea } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { useToast } from '@/components/Toast';
import { friendlyMessage, notServedYet } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';
import { ReferralSettingsPanel } from './ReferralSettingsPanel';
import { playerLabel, REFERRAL_STATUS, STATUS_FILTERS } from './labels';

const STATUS_VALUES = new Set<string>(['pending', 'qualified', 'rewarded', 'revoked']);

export function ReferralsPage() {
  const me = useCurrentUser();
  const isAdmin = me.role === 'admin';
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const rawStatus = params.get('status') ?? '';
  const status = STATUS_VALUES.has(rawStatus) ? (rawStatus as ReferralStatus) : undefined;
  const flaggedOnly = params.get('flagged') === '1';
  const pageNum = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;
  const [revoking, setRevoking] = useState<AdminReferral | null>(null);
  const [note, setNote] = useState('');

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

  const list = useQuery({
    queryKey: ['referrals', { q, status, flaggedOnly, page }],
    queryFn: () => listReferrals({ q: q || undefined, status, flagged: flaggedOnly, page }),
    placeholderData: (prev) => prev,
  });

  /** Swap a saved referral into every cached page so the row updates at once, then refetch for the totals. */
  function applySaved(saved: AdminReferral) {
    qc.setQueriesData<ReferralList>({ queryKey: ['referrals'] }, (old) => old && { ...old, referrals: old.referrals.map((r) => (r.id === saved.id ? saved : r)) });
    void qc.invalidateQueries({ queryKey: ['referrals'] });
  }

  const revoke = useMutation({
    mutationFn: ({ id, text }: { id: number; text: string }) => revokeReferral(id, text),
    onSuccess: (saved) => {
      applySaved(saved);
      toast.success(`Reward for ${playerLabel(saved.refereeName, saved.refereeId)} revoked`);
      setRevoking(null);
      setNote('');
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const flag = useMutation({
    mutationFn: ({ id, flagged }: { id: number; flagged: boolean }) => flagReferral(id, flagged),
    onSuccess: (saved) => {
      applySaved(saved);
      toast.success(saved.flagged ? 'Flagged for review' : 'Flag cleared');
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const columns: Column<AdminReferral>[] = [
    { key: 'referrer', header: 'Invited by', cell: (r) => playerLabel(r.referrerName, r.referrerId) },
    { key: 'referee', header: 'Friend', cell: (r) => playerLabel(r.refereeName, r.refereeId) },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <div className="flex items-center gap-2 max-md:flex-wrap">
          <Badge tone={REFERRAL_STATUS[r.status].tone}>{REFERRAL_STATUS[r.status].label}</Badge>
          {r.flagged && (
            <Badge tone="red" title={r.flagReason ?? undefined}>
              Flagged
            </Badge>
          )}
        </div>
      ),
    },
    { key: 'coins', header: 'Coins paid', cell: (r) => formatNumber(r.coinsPaid), className: 'text-right tabular-nums' },
    { key: 'joined', header: 'Joined', cell: (r) => <DateTime value={r.createdAt} /> },
    { key: 'rewarded', header: 'Rewarded', cell: (r) => <DateTime value={r.rewardedAt} /> },
  ];
  if (isAdmin) {
    columns.push({
      key: 'actions',
      header: '',
      cell: (r) => (
        <div className="flex justify-end gap-2 max-md:flex-wrap max-md:justify-start">
          <Button
            size="sm"
            disabled={flag.isPending}
            aria-label={`${r.flagged ? 'Clear flag on' : 'Flag'} ${playerLabel(r.refereeName, r.refereeId)}`}
            onClick={() => flag.mutate({ id: r.id, flagged: !r.flagged })}
          >
            {r.flagged ? 'Clear flag' : 'Flag'}
          </Button>
          {r.status === 'rewarded' && (
            <Button size="sm" variant="danger" aria-label={`Revoke reward for ${playerLabel(r.refereeName, r.refereeId)}`} onClick={() => setRevoking(r)}>
              Revoke
            </Button>
          )}
        </div>
      ),
    });
  }

  return (
    <div>
      <PageHeader title="Referrals" subtitle="Rewards for players who bring friends. Admins change the rules and take rewards back." />
      <ReferralSettingsPanel />

      {list.data && <StatsRow stats={list.data.stats} />}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-64">
          <Input label="Search" type="search" placeholder="Name or user ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="w-56">
          <Select label="Status" value={status ?? ''} onChange={(e) => update({ status: e.target.value })}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={flaggedOnly} onChange={(e) => update({ flagged: e.target.checked ? '1' : null })} />
          Flagged only
        </label>
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={notServedYet(list.error, 'Referrals')} onRetry={() => void list.refetch()} title="Couldn't load referrals" />
      ) : (
        <>
          <DataTable
            caption="Referrals"
            columns={columns}
            rows={list.data?.referrals}
            rowKey={(r) => r.id}
            loading={list.isPending}
            empty={<EmptyState title="No referrals found">{q || status || flaggedOnly ? 'Try different filters.' : 'Nobody has joined through an invite yet.'}</EmptyState>}
          />
          {list.data && <Pagination page={page} count={list.data.referrals.length} onPage={(p) => update({ page: p })} />}
        </>
      )}

      <Dialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title="Revoke this reward?"
        dismissible={!revoke.isPending}
        footer={
          <>
            <Button onClick={() => setRevoking(null)} disabled={revoke.isPending}>
              Cancel
            </Button>
            <Button variant="danger" disabled={note.trim().length === 0} loading={revoke.isPending} onClick={() => revoking && revoke.mutate({ id: revoking.id, text: note.trim() })}>
              Revoke reward
            </Button>
          </>
        }
      >
        {revoking && (
          <div className="space-y-3 text-sm text-slate-700">
            <p>
              {playerLabel(revoking.referrerName, revoking.referrerId)} was paid {formatNumber(revoking.coinsPaid)} coins for inviting {playerLabel(revoking.refereeName, revoking.refereeId)}. Revoking takes those
              coins back and ends this referral.
            </p>
            <Textarea label="Why? (required)" value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
          </div>
        )}
      </Dialog>
    </div>
  );
}

function StatsRow({ stats }: { stats: ReferralStats }) {
  const tiles: [string, number][] = [
    ['Invited', stats.invited],
    ['Played first Daily', stats.qualified],
    ['Rewarded', stats.rewarded],
    ['Flagged', stats.flagged],
    ['Coins paid', stats.coinsPaid],
  ];
  return (
    <dl aria-label="Referral totals" className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
      {tiles.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <dt className="text-xs font-medium text-slate-500">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{formatNumber(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
