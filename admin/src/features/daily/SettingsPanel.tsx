import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getSettings, updateSettings } from '@/api/daily';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { Skeleton } from '@/components/feedback';
import { Input } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';

/** How many questions a Daily Challenge has. Admins change it; editors see it. */
export function SettingsPanel() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['daily-settings'], queryFn: getSettings });
  const [text, setText] = useState<string | null>(null); // null: show what is saved

  const save = useMutation({
    mutationFn: (n: number) => updateSettings(n),
    onSuccess: (s) => {
      toast.success(`Days now have ${s.dailyCount} questions`);
      setText(null);
      void qc.invalidateQueries({ queryKey: ['daily-settings'] });
      void qc.invalidateQueries({ queryKey: ['daily-schedule'] });
      void qc.invalidateQueries({ queryKey: ['daily'] });
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  if (settings.isPending) return <Skeleton className="mb-4 h-16 w-full" />;
  if (settings.isError) return null; // the schedule itself says what the target is

  const s = settings.data;
  const shown = text ?? String(s.dailyCount);
  const n = Number(shown);
  const valid = Number.isInteger(n) && n >= s.minDailyCount && n <= s.maxDailyCount;
  const changed = valid && n !== s.dailyCount;

  return (
    <section aria-label="Daily settings" className="mb-5 rounded-lg border border-slate-200 bg-white p-4">
      {me.role === 'admin' ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed) save.mutate(n);
          }}
        >
          <div className="w-40">
            <Input
              label="Questions per day"
              type="number"
              min={s.minDailyCount}
              max={s.maxDailyCount}
              value={shown}
              error={!valid ? `Between ${s.minDailyCount} and ${s.maxDailyCount}` : undefined}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" disabled={!changed} loading={save.isPending}>
            Save
          </Button>
          <p className="max-w-md pb-2 text-xs text-slate-500">
            Applies to days that aren't approved yet, and the easy / medium / hard mix scales with it (10 is 4, 4 and 2). A day that is already approved keeps its size.
          </p>
        </form>
      ) : (
        <p className="text-sm text-slate-700">
          A day has <strong>{s.dailyCount}</strong> questions. An admin can change that.
        </p>
      )}
    </section>
  );
}
