import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { createPool, listPools } from '@/api/livePools';
import type { LivePool } from '@/api/types';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { EmptyState, ErrorBanner, Notice, PageHeader } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { friendlyMessage, notServedYet } from '@/lib/errors';
import { NameDialog } from './NameDialog';
import { poolWarnings, usePerGame } from './warnings';

export function LivePoolsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const pools = useQuery({ queryKey: ['live-pools'], queryFn: listPools });
  const perGame = usePerGame();

  const create = useMutation({
    mutationFn: createPool,
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['live-pools'] });
      void navigate(`/live-pools/${p.id}`);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const columns: Column<LivePool>[] = [
    {
      key: 'name',
      header: 'Pool',
      cell: (p) => (
        <span className="flex items-center gap-2 max-md:flex-wrap">
          <Link to={`/live-pools/${p.id}`} className="font-medium text-indigo-700 hover:underline">
            {p.name}
          </Link>
          {p.active && <Badge tone="green">Active</Badge>}
        </span>
      ),
    },
    { key: 'usable', header: 'Usable', cell: (p) => `${p.usable} of ${p.questions}${p.paused > 0 ? ` (${p.paused} paused)` : ''}`, className: 'tabular-nums' },
    { key: 'left', header: 'Not played yet', cell: (p) => `${p.left} of ${p.total} left`, className: 'tabular-nums' },
    { key: 'levels', header: 'Easy / medium / hard', cell: (p) => `${p.levels.easy} / ${p.levels.medium} / ${p.levels.hard}`, className: 'tabular-nums' },
    {
      key: 'warnings',
      header: 'Before an event',
      cell: (p) => (
        <ul className="space-y-1">
          {poolWarnings(p, perGame).map((w) => (
            <li key={w}>
              <Badge tone="amber">{w}</Badge>
            </li>
          ))}
        </ul>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Live question pools" subtitle="Questions kept for live rooms. A question in a pool isn't played anywhere else.">
        <Button variant="primary" onClick={() => setCreating(true)}>
          New pool
        </Button>
      </PageHeader>
      {pools.data && !pools.data.some((p) => p.active) && (
        <div className="mb-4">
          <Notice>No pool is active, so a room with no topic picks general questions.</Notice>
        </div>
      )}
      {pools.isError ? (
        <ErrorBanner error={notServedYet(pools.error, 'Live question pools')} onRetry={() => void pools.refetch()} title="Couldn't load the pools" />
      ) : (
        <DataTable
          caption="Live question pools"
          columns={columns}
          rows={pools.data}
          rowKey={(p) => p.id}
          loading={pools.isPending}
          empty={<EmptyState title="No pools yet">Create one, then write questions for your event.</EmptyState>}
        />
      )}
      {creating && <NameDialog title="New pool" confirmLabel="Create" loading={create.isPending} onConfirm={(name) => create.mutate(name)} onCancel={() => setCreating(false)} />}
    </div>
  );
}
