import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addToPool, listPools } from '@/api/livePools';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { ErrorBanner, Notice } from '@/components/feedback';
import { Select } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { invalidateQuestions } from '../questions/queries';

/** Topic Play offers a category only from this many questions (the server's MinPlayable). */
const MIN_PLAYABLE = 30;
const count = (n: number) => `${n} question${n === 1 ? '' : 's'}`;

interface Props {
  ids: string[];
  /** Fixed on a pool's own page. Without it, staff choose. */
  poolId?: number;
  onClose: () => void;
  onAdded: () => void;
}

/** Adds questions to a live pool, after showing what can't be added and what players would lose. */
export function AddToPoolDialog({ ids, poolId, onClose, onAdded }: Props) {
  const qc = useQueryClient();
  const toast = useToast();
  const [chosen, setChosen] = useState<number | null>(poolId ?? null);
  const pools = useQuery({ queryKey: ['live-pools'], queryFn: listPools, enabled: poolId === undefined });
  const preview = useQuery({
    queryKey: ['live-pool-preview', chosen, ids],
    queryFn: () => addToPool(chosen ?? 0, ids, true),
    enabled: chosen !== null,
    gcTime: 0,
    staleTime: 0,
  });

  const add = useMutation({
    mutationFn: () => addToPool(chosen ?? 0, ids),
    onSuccess: (r) => {
      toast.success(`${count(r.done.length)} added to the pool`);
      invalidateQuestions(qc);
      onAdded();
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const p = preview.data;
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      dismissible={!add.isPending}
      title="Add to live pool"
      footer={
        <>
          <Button onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!p || p.done.length === 0 || preview.isFetching} loading={add.isPending} onClick={() => add.mutate()}>
            {p ? `Add ${count(p.done.length)}` : 'Add'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {poolId === undefined && (
          <Select label="Pool" value={chosen ?? ''} onChange={(e) => setChosen(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Choose a pool</option>
            {pools.data?.map((pool) => (
              <option key={pool.id} value={pool.id}>
                {pool.name}
                {pool.active ? ' (active)' : ''}
              </option>
            ))}
          </Select>
        )}
        {pools.data?.length === 0 && <p>There are no pools yet. Create one under “Live question pools”.</p>}
        <p>Questions in a live pool are played only in live rooms: not in Topic Play, practice, duels or the Daily Challenge. Writing new questions for events is better than moving ones players already have.</p>
        {preview.isError && <ErrorBanner error={preview.error} title="Couldn't check these questions" />}
        {preview.isFetching && <p className="text-slate-500">Checking…</p>}
        {p && p.hides.length > 0 && (
          <Notice tone="warning" title="This hides a category from players">
            <ul>
              {p.hides.map((h) => (
                <li key={h.id}>
                  {h.name.en} would have {h.servable}, and Topic Play needs {MIN_PLAYABLE}.
                </li>
              ))}
            </ul>
          </Notice>
        )}
        {p && p.failed.length > 0 && (
          <div>
            <p className="font-medium">{count(p.failed.length)} can't be added</p>
            <ul className="mt-1 max-h-40 overflow-y-auto max-md:max-h-none">
              {p.failed.map((f) => (
                <li key={f.id}>
                  <span className="font-mono">{f.id}</span>: {f.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
