import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { autofillWeek, getSchedule } from '@/api/daily';
import type { ScheduleDay } from '@/api/types';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/Dialog';
import { ErrorBanner, PageHeader, Skeleton } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { addDays, isValidDay, todayEAT } from '@/lib/eat';
import { friendlyMessage } from '@/lib/errors';
import { DayDetail } from './DayDetail';
import { dayLabel, playersWillSeeUnavailable, statusBadge } from './dayStatus';
import { SettingsPanel } from './SettingsPanel';

function ScheduleList({ days, selected, onSelect }: { days: ScheduleDay[]; selected: string; onSelect: (day: string) => void }) {
  const today = todayEAT();
  return (
    <ul className="space-y-1.5">
      {days.map((d) => {
        const badge = statusBadge(d);
        const alarm = playersWillSeeUnavailable(d, today, addDays(today, 1));
        return (
          <li key={d.day}>
            <button
              type="button"
              aria-current={d.day === selected ? 'date' : undefined}
              onClick={() => onSelect(d.day)}
              className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm ${
                d.day === selected ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span>
                <span className="block font-medium text-slate-900">{dayLabel(d.day)}</span>
                <span className="text-xs text-slate-500">
                  #{d.number} · {d.count} of {d.target} picked
                </span>
              </span>
              <span className="flex flex-col items-end gap-1">
                <Badge tone={badge.tone}>{badge.label}</Badge>
                {alarm && <Badge tone="red">Players see “unavailable”</Badge>}
                {d.warnings.length > 0 && (
                  <Badge tone="amber" title={d.warnings.map((w) => w.message).join('\n')}>
                    {d.warnings.length} {d.warnings.length === 1 ? 'warning' : 'warnings'}
                  </Badge>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function DailyPage() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const today = todayEAT();
  const requested = params.get('day') ?? '';
  const day = isValidDay(requested) ? requested : today;
  const setDay = (d: string) => setParams(d === today ? {} : { day: d }, { replace: true });
  const [confirmWeek, setConfirmWeek] = useState(false);

  const schedule = useQuery({ queryKey: ['daily-schedule', today], queryFn: () => getSchedule(today) });

  const fillWeek = useMutation({
    mutationFn: () => autofillWeek(today),
    onSuccess: () => {
      toast.success('The open days are filled in. Review each one, then approve it.');
      void qc.invalidateQueries({ queryKey: ['daily-schedule'] });
      void qc.invalidateQueries({ queryKey: ['daily'] });
      void qc.invalidateQueries({ queryKey: ['daily-candidates'] });
    },
    onError: (err) => toast.error(friendlyMessage(err)),
    onSettled: () => setConfirmWeek(false),
  });

  const open = schedule.data?.days.some((d) => !d.frozen && d.status !== 'approved') ?? false;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Daily Challenge"
        subtitle="Pick each day's questions, put them in order and approve the day. Players only get a day an editor has approved."
      />
      <SettingsPanel />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <aside aria-label="Schedule">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">This week</h2>
            <Button size="sm" onClick={() => setConfirmWeek(true)} disabled={!open || fillWeek.isPending} title="Optional: fills the empty places of every open day for you to review.">
              Auto-fill the week
            </Button>
          </div>
          {schedule.isPending && (
            <div className="space-y-1.5" aria-busy="true">
              {Array.from({ length: 7 }, (_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          )}
          {schedule.isError && <ErrorBanner error={schedule.error} onRetry={() => void schedule.refetch()} title="Couldn't load the schedule" />}
          {schedule.data && <ScheduleList days={schedule.data.days} selected={day} onSelect={setDay} />}
        </aside>
        <DayDetail key={day} day={day} onDay={setDay} />
      </div>

      <ConfirmDialog
        open={confirmWeek}
        title="Auto-fill the week?"
        message="Fills only the empty places of days that aren't approved or played, keeping anything you already picked. Nothing is approved: you still review and approve each day."
        confirmLabel="Auto-fill the week"
        loading={fillWeek.isPending}
        onConfirm={() => fillWeek.mutate()}
        onCancel={() => setConfirmWeek(false)}
      />
    </div>
  );
}
