import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { getSchedule } from '@/api/daily';
import { getDashboard } from '@/api/dashboard';
import { listPools } from '@/api/livePools';
import { listRooms } from '@/api/rooms';
import type { DashboardSummary } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge } from '@/components/Badge';
import { ErrorBanner, PageHeader, Skeleton } from '@/components/feedback';
import { dayLabel, playersWillSeeUnavailable, statusBadge } from '@/features/daily/dayStatus';
import { poolWarnings, usePerGame } from '@/features/livepools/warnings';
import { addDays, todayEAT } from '@/lib/eat';

/** How often the numbers reload while the page is open. */
const REFRESH_MS = 60_000;

function Panel({ title, to, link, children }: { title: string; to?: string; link?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {to && (
          <Link to={to} className="text-sm text-indigo-700 hover:underline">
            {link}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, to }: { label: string; value: number | undefined; to?: string }) {
  const body = (
    <>
      <span className="block text-sm text-slate-500">{label}</span>
      {value === undefined ? <Skeleton className="mt-2 h-7 w-12" /> : <span className="mt-1 block text-2xl font-semibold text-slate-900">{value.toLocaleString('en')}</span>}
    </>
  );
  const box = 'block rounded-lg border border-slate-200 bg-white p-4';
  return to ? (
    <Link to={to} className={`${box} hover:bg-slate-50`}>
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  );
}

/** One measure, so one colour. Every bar carries its number, which stands in for an axis. */
function PlaysChart({ days }: { days: DashboardSummary['daily'] }) {
  const max = Math.max(1, ...days.map((d) => d.finished));
  return (
    <ul className="flex h-40 items-end gap-2">
      {days.map((d, i) => {
        const label = i === days.length - 1 ? 'Today' : dayLabel(d.day).split(' ')[0];
        return (
          <li key={d.day} title={`${dayLabel(d.day)}: ${d.finished} finished`} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end">
            <span className="text-xs text-slate-700">{d.finished.toLocaleString('en')}</span>
            <span className="flex w-full flex-1 items-end justify-center border-b border-slate-300">
              <span aria-hidden className="block w-6 max-w-full rounded-t bg-indigo-600 group-hover:bg-indigo-500 dark:bg-indigo-400" style={{ height: `${(d.finished / max) * 100}%` }} />
            </span>
            <span className="mt-1 text-xs text-slate-500">{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function DashboardPage() {
  const user = useCurrentUser();
  const summary = useQuery({ queryKey: ['dashboard'], queryFn: getDashboard, refetchInterval: REFRESH_MS });
  const schedule = useQuery({ queryKey: ['dashboard', 'schedule'], queryFn: () => getSchedule() });
  const rooms = useQuery({ queryKey: ['dashboard', 'rooms'], queryFn: listRooms, refetchInterval: REFRESH_MS });
  const pools = useQuery({ queryKey: ['live-pools'], queryFn: listPools });
  const perGame = usePerGame();

  const s = summary.data;
  const today = todayEAT();
  const tomorrow = addDays(today, 1);

  // What needs a person, most urgent first. Only things that are waiting are listed.
  const todo: { key: string; text: string; to: string; urgent?: boolean }[] = [];
  for (const d of schedule.data?.days ?? []) {
    if (playersWillSeeUnavailable(d, today, tomorrow)) {
      todo.push({ key: d.day, text: `${d.day === today ? 'Today' : 'Tomorrow'}'s Daily Challenge isn't approved`, to: `/daily?day=${d.day}`, urgent: true });
    }
  }
  const add = (n: number | undefined, one: string, many: string, to: string) => {
    if (n) todo.push({ key: to, text: `${n} ${n === 1 ? one : many}`, to });
  };
  add(s?.todo.prizesClaimed, 'prize to pay', 'prizes to pay', '/prizes');
  add(s?.todo.openReports, 'open question report', 'open question reports', '/reports');
  add(s?.todo.inReview, 'question to review', 'questions to review', '/review');
  const active = pools.data?.find((p) => p.active);
  if (active && poolWarnings(active, perGame).length > 0) {
    todo.push({ key: 'pool', text: `The live question pool "${active.name}" is running short`, to: `/live-pools/${active.id}` });
  }

  const sources = [summary, schedule, pools];
  const failed = sources.some((q) => q.isError);
  const loading = sources.some((q) => q.isPending);

  return (
    <>
      <PageHeader title="Dashboard" subtitle="Days run from midnight to midnight, Ethiopian time." />
      <div className="space-y-4">
        {summary.isError && <ErrorBanner error={summary.error} onRetry={() => void summary.refetch()} title="Couldn't load the numbers" />}

        {!summary.isError && (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Tile label="Players" value={s?.players.total} to={user.role === 'admin' ? '/users' : undefined} />
            <Tile label="New today" value={s?.players.newToday} />
            <Tile label="Active today" value={s?.players.activeToday} />
            <Tile label="Finished today's Daily" value={s?.daily.at(-1)?.finished} to="/leaderboard" />
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Needs attention">
            {todo.length > 0 && (
              <ul className="divide-y divide-slate-100">
                {todo.map((t) => (
                  <li key={t.key} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <Link to={t.to} className="text-indigo-700 hover:underline">
                      {t.text}
                    </Link>
                    {t.urgent && <Badge tone="red">Urgent</Badge>}
                  </li>
                ))}
              </ul>
            )}
            {loading && !failed && <Skeleton className="h-5 w-48" />}
            {/* Never say "all clear" when a check didn't run. */}
            {failed && <p className="mt-2 text-sm text-slate-500">Some checks couldn't be loaded, so this list may be incomplete.</p>}
            {!loading && !failed && todo.length === 0 && <p className="text-sm text-slate-500">Nothing is waiting for you.</p>}
          </Panel>

          <Panel title="Daily Challenges finished, last 7 days">
            {s ? <PlaysChart days={s.daily} /> : summary.isError ? <p className="text-sm text-slate-500">Not available.</p> : <Skeleton className="h-40 w-full" />}
          </Panel>

          <Panel title="Next 7 days" to="/daily" link="Open the schedule">
            {schedule.isError && <ErrorBanner error={schedule.error} onRetry={() => void schedule.refetch()} />}
            {schedule.isPending && <Skeleton className="h-40 w-full" />}
            <ul className="divide-y divide-slate-100">
              {schedule.data?.days.map((d) => {
                const b = statusBadge(d);
                return (
                  <li key={d.day} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <Link to={`/daily?day=${d.day}`} className="text-slate-900 hover:underline">
                      {d.day === today ? 'Today' : dayLabel(d.day)}
                    </Link>
                    <span className="flex items-center gap-3 text-slate-500">
                      {d.count} of {d.target} picked
                      <Badge tone={b.tone}>{b.label}</Badge>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Panel>

          <Panel title="Live rooms open now" to="/live" link="Open live rooms">
            {rooms.isError && <ErrorBanner error={rooms.error} onRetry={() => void rooms.refetch()} />}
            {rooms.isPending && <Skeleton className="h-8 w-32" />}
            {rooms.data && (
              <p className="text-sm text-slate-500">
                <span className="mr-1.5 text-2xl font-semibold text-slate-900">{rooms.data.rooms.length}</span>
                {rooms.data.rooms.length === 1 ? 'room' : 'rooms'}, {rooms.data.rooms.reduce((n, r) => n + r.players, 0)} players in them
              </p>
            )}
            {pools.data && (
              <p className="mt-2 text-sm text-slate-500">
                Questions come from:{' '}
                {active ? (
                  <Link to={`/live-pools/${active.id}`} className="text-indigo-700 hover:underline">
                    {active.name}
                  </Link>
                ) : (
                  'the general bank (no pool is active)'
                )}
              </p>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
