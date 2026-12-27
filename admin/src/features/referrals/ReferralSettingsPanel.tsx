import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getReferralSettings, updateReferralSettings } from '@/api/referrals';
import type { ReferralSettings } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { ErrorBanner, Skeleton } from '@/components/feedback';
import { Input } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage, notServedYet } from '@/lib/errors';

type Draft = Record<'referrerCoins' | 'refereeCoins' | 'dailyCap' | 'lifetimeCap', string> & { enabled: boolean };

const toDraft = (s: ReferralSettings): Draft => ({
  enabled: s.enabled,
  referrerCoins: String(s.referrerCoins),
  refereeCoins: String(s.refereeCoins),
  dailyCap: String(s.dailyCap),
  lifetimeCap: String(s.lifetimeCap),
});

/** A whole number from 0 up to `max`, or an error message. */
function check(text: string, max: number): string | undefined {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= max ? undefined : `A whole number from 0 to ${max}`;
}

/** Reward amounts and limits for referrals. Admins change them; editors see them. */
export function ReferralSettingsPanel() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['referral-settings'], queryFn: getReferralSettings });
  const [draft, setDraft] = useState<Draft | null>(null); // null: show what is saved

  const save = useMutation({
    mutationFn: (d: Draft) =>
      updateReferralSettings({
        enabled: d.enabled,
        referrerCoins: Number(d.referrerCoins),
        refereeCoins: Number(d.refereeCoins),
        dailyCap: Number(d.dailyCap),
        lifetimeCap: Number(d.lifetimeCap),
      }),
    onSuccess: (saved) => {
      toast.success('Referral settings saved');
      setDraft(null);
      qc.setQueryData(['referral-settings'], saved);
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  if (settings.isPending) return <Skeleton className="mb-4 h-32 w-full" />;
  if (settings.isError) {
    return (
      <div className="mb-5">
        <ErrorBanner error={notServedYet(settings.error, 'Referrals')} onRetry={() => void settings.refetch()} title="Couldn't load referral settings" />
      </div>
    );
  }

  const s = settings.data;
  const isAdmin = me.role === 'admin';
  const d = draft ?? toDraft(s);
  const errors = {
    referrerCoins: check(d.referrerCoins, s.limits.maxCoins),
    refereeCoins: check(d.refereeCoins, s.limits.maxCoins),
    dailyCap: check(d.dailyCap, s.limits.maxDailyCap),
    lifetimeCap: check(d.lifetimeCap, s.limits.maxLifetimeCap),
  };
  const valid = !Object.values(errors).some(Boolean);
  const saved = toDraft(s);
  const changed = (Object.keys(saved) as (keyof Draft)[]).some((k) => saved[k] !== d[k]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...d, [key]: value });

  if (!isAdmin) {
    return (
      <section aria-label="Referral settings" className="mb-5 rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">
        {s.enabled ? (
          <p>
            The inviter earns <strong>{s.referrerCoins}</strong> coins and the friend earns <strong>{s.refereeCoins}</strong>. Limits: {s.dailyCap} a day, {s.lifetimeCap} in total per inviter. An admin can change
            these.
          </p>
        ) : (
          <p>Referral rewards are switched off. An admin can turn them on.</p>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Referral settings" className="mb-5 rounded-lg border border-slate-200 bg-white p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && changed) save.mutate(d);
        }}
      >
        <label className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-800">
          <input type="checkbox" checked={d.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Referral rewards are on
        </label>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Input label="Inviter coins" type="number" min={0} value={d.referrerCoins} error={errors.referrerCoins} onChange={(e) => set('referrerCoins', e.target.value)} />
          <Input label="Friend coins" type="number" min={0} value={d.refereeCoins} error={errors.refereeCoins} onChange={(e) => set('refereeCoins', e.target.value)} />
          <Input label="Rewards per day" type="number" min={0} value={d.dailyCap} error={errors.dailyCap} onChange={(e) => set('dailyCap', e.target.value)} />
          <Input label="Rewards in total" type="number" min={0} value={d.lifetimeCap} error={errors.lifetimeCap} onChange={(e) => set('lifetimeCap', e.target.value)} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={!valid || !changed} loading={save.isPending}>
            Save
          </Button>
          <p className="max-w-xl text-xs text-slate-500">
            Applies to rewards from now on. Coins already paid are not changed. A friend counts once they have signed up and played their first Daily Challenge; the limits are per inviter.
          </p>
        </div>
      </form>
    </section>
  );
}
