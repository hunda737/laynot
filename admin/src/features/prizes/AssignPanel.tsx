import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { assignWeek } from '@/api/prizes';
import { listSponsors } from '@/api/sponsors';
import type { PrizeWeek } from '@/api/types';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { PLACE_LABELS } from './labels';

/** Admin only, before a week settles: choose its sponsor and what each place wins. Leaving it alone means rotation and the defaults. */
export function AssignPanel({ week }: { week: PrizeWeek }) {
  const qc = useQueryClient();
  const toast = useToast();
  const sponsors = useQuery({ queryKey: ['sponsors'], queryFn: listSponsors });
  const [sponsorId, setSponsorId] = useState(week.assigned && week.sponsor ? String(week.sponsor.id) : '');
  const [amounts, setAmounts] = useState(week.amounts.map(String));
  const [invalid, setInvalid] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: { sponsorId: number | null; amounts: number[] }) => assignWeek(week.weekStart, body),
    onSuccess: (data) => {
      qc.setQueryData(['prizes', 'week', week.weekStart], data);
      void qc.invalidateQueries({ queryKey: ['prizes', 'weeks'] });
      toast.success('Saved the sponsor and prizes for this week.');
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const nums = amounts.map((a) => Number(a));
    if (nums.some((n) => !Number.isInteger(n) || n < 1 || n > 1_000_000)) {
      setInvalid('Each prize must be a whole number of Birr, from 1 to 1,000,000.');
      return;
    }
    setInvalid(null);
    save.mutate({ sponsorId: sponsorId ? Number(sponsorId) : null, amounts: nums });
  }

  const active = sponsors.data?.sponsors.filter((s) => s.active || String(s.id) === sponsorId) ?? [];

  return (
    <form onSubmit={submit} className="mb-6 rounded-lg border border-slate-200 bg-white p-4" aria-label="Sponsor and prizes">
      <h2 className="mb-1 text-sm font-semibold text-slate-900">Sponsor and prizes</h2>
      <p className="mb-3 text-xs text-slate-500">
        Until the week settles you can pick its sponsor and prizes. With no sponsor picked, the active sponsors take turns. Once it settles
        they are fixed.
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Select label="Sponsor" value={sponsorId} onChange={(e) => setSponsorId(e.target.value)} disabled={sponsors.isPending}>
          <option value="">Rotation{!week.assigned && week.sponsor ? ` (${week.sponsor.name})` : ''}</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.active ? '' : ' (inactive)'}
            </option>
          ))}
        </Select>
        {PLACE_LABELS.map((label, i) => (
          <Input
            key={label}
            label={`${label} prize (Birr)`}
            type="number"
            min={1}
            inputMode="numeric"
            value={amounts[i] ?? ''}
            onChange={(e) => setAmounts((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
          />
        ))}
      </div>
      {invalid && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {invalid}
        </p>
      )}
      <div className="mt-3">
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
