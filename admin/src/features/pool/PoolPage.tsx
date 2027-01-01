import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { getAttention, getPoolHealth } from '@/api/pool';
import type { AttentionItem, AttentionReason, CategoryHealth, DailyHealth, Difficulty, HealthCell, HealthStatus, PoolHealth } from '@/api/types';
import { Badge, DifficultyBadge } from '@/components/Badge';
import type { Tone } from '@/components/Badge';
import { CARDS } from '@/components/cards';
import { EmptyState, ErrorBanner, Notice, PageHeader, Skeleton } from '@/components/feedback';

const STATUS: Record<HealthStatus, { label: string; tone: Tone }> = {
  ok: { label: 'OK', tone: 'green' },
  low: { label: 'Refill', tone: 'red' },
  empty: { label: 'Empty', tone: 'red' },
  nodata: { label: 'No players yet', tone: 'slate' },
};

const REASON: Record<AttentionReason, { label: string; tone: Tone }> = {
  too_easy: { label: 'Too easy', tone: 'amber' },
  too_hard: { label: 'Too hard', tone: 'amber' },
  reported: { label: 'Reported', tone: 'red' },
  skipped: { label: 'Skipped a lot', tone: 'amber' },
  expiring: { label: 'Expiring', tone: 'blue' },
};

const LEVEL: Record<Difficulty, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

function days(n: number): string {
  if (n < 1) return 'under a day';
  return `${Math.round(n)} ${Math.round(n) === 1 ? 'day' : 'days'}`;
}

function Cell({ cell }: { cell: HealthCell }) {
  const s = STATUS[cell.status];
  return (
    <td role="cell" data-label={LEVEL[cell.level]} className={`px-3 py-2 align-top ${CARDS.cell}`}>
      <div className={CARDS.value}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={s.tone}>{s.label}</Badge>
          <span className="text-sm text-slate-900">{cell.servable}</span>
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          {cell.runwayDays !== null
            ? `${days(cell.runwayDays)} left for heavy players`
            : cell.servable === 0
              ? 'no questions'
              : 'nobody has played it lately'}
        </p>
      </div>
    </td>
  );
}

function CategoryRows({ categories }: { categories: CategoryHealth[] }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table role="table" className={`w-full text-left text-sm ${CARDS.table}`}>
        <caption className="sr-only">Questions left by category and level</caption>
        <thead role="rowgroup" className="max-md:block max-md:border-0 border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
          <tr role="row">
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Category
            </th>
            {(['easy', 'medium', 'hard'] as const).map((l) => (
              <th key={l} role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
                <DifficultyBadge difficulty={l} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={`divide-y divide-slate-100 ${CARDS.body}`}>
          {categories.map((c) => (
            <tr key={c.id} role="row" className={CARDS.row}>
              <th role="rowheader" scope="row" className="px-3 py-2 text-left align-top font-medium text-slate-900 max-md:block max-md:px-0 max-md:py-1">
                {c.name.en}
                <div className="mt-0.5 flex items-center gap-1.5 text-xs font-normal max-md:flex-wrap text-slate-500">
                  {c.servable} questions
                  {c.hidden && <Badge title="An admin has hidden this category">Hidden</Badge>}
                  {!c.hidden && !c.playable && (
                    <Badge tone="red" title="Topic Play hides a category with fewer than 30 questions">
                      Hidden from players
                    </Badge>
                  )}
                </div>
              </th>
              {c.levels.map((cell) => (
                <Cell key={cell.level} cell={cell} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DAILY_STATUS: Record<DailyHealth['status'], { label: string; tone: Tone; hint: string }> = {
  ok: { label: 'OK', tone: 'green', hint: 'Questions come round again no sooner than the wanted gap.' },
  short: { label: 'Short', tone: 'amber', hint: 'Questions will repeat sooner than the wanted gap.' },
  low: { label: 'Refill', tone: 'red', hint: "Can't fill the schedule without repeating." },
};

function DailyReserve({ health }: { health: PoolHealth }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table role="table" className={`w-full text-left text-sm ${CARDS.table}`}>
        <caption className="sr-only">Questions reserved for the Daily Challenge, by level</caption>
        <thead role="rowgroup" className="max-md:block max-md:border-0 border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
          <tr role="row">
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Level
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Reserved
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Used a day
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Lasts
            </th>
            <th role="columnheader" scope="col" className={`px-3 py-2 font-medium ${CARDS.th}`}>
              Status
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className={`divide-y divide-slate-100 ${CARDS.body}`}>
          {health.daily.map((d) => {
            const s = DAILY_STATUS[d.status];
            return (
              <tr key={d.level} role="row" className={CARDS.row}>
                <th role="rowheader" scope="row" className="px-3 py-2 text-left max-md:block max-md:px-0 max-md:py-1">
                  <DifficultyBadge difficulty={d.level} />
                </th>
                <td role="cell" data-label="Reserved" className={`px-3 py-2 ${CARDS.cell}`}>
                  {d.reserve}
                </td>
                <td role="cell" data-label="Used a day" className={`px-3 py-2 ${CARDS.cell}`}>
                  {d.perDay}
                </td>
                <td role="cell" data-label="Lasts" className={`px-3 py-2 ${CARDS.cell}`}>
                  {days(d.days)}
                </td>
                <td role="cell" data-label="Status" className={`px-3 py-2 ${CARDS.cell}`}>
                  <Badge tone={s.tone} title={s.hint}>
                    {s.label}
                  </Badge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AttentionList({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white">
        <EmptyState title="Nothing needs attention">Questions that almost everyone or almost no one gets right, or that are reported, skipped or about to expire, show up here.</EmptyState>
      </div>
    );
  }
  return (
    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
      {items.map((a) => (
        <li key={`${a.id}-${a.reason}`} className="flex flex-wrap items-start gap-3 px-4 py-3">
          <Badge tone={REASON[a.reason].tone}>{REASON[a.reason].label}</Badge>
          <div className="min-w-0 flex-1">
            <p className="text-sm text-slate-900">
              <Link to={`/questions/${a.id}`} className="font-mono text-indigo-700 hover:underline">
                {a.id}
              </Link>{' '}
              {a.text}
            </p>
            <p className="text-xs text-slate-500">{a.detail}</p>
          </div>
          <DifficultyBadge difficulty={a.level} />
        </li>
      ))}
    </ul>
  );
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {hint && <p className="mb-3 mt-0.5 text-sm text-slate-500">{hint}</p>}
      {children}
    </section>
  );
}

/** Where questions are running out, and which ones need fixing. */
export function PoolPage() {
  const health = useQuery({ queryKey: ['pool-health'], queryFn: getPoolHealth });
  const attention = useQuery({ queryKey: ['pool-attention'], queryFn: getAttention });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Pool health" subtitle="Check weekly. Refill any category and level where heavy players are close to running out." />

      <Section title="Needs attention" hint="Fix or retire these. Players report them, skip them, or almost all get them right, or wrong.">
        {attention.isPending && <Skeleton className="h-24 w-full" />}
        {attention.isError && <ErrorBanner error={attention.error} onRetry={() => void attention.refetch()} title="Couldn't load the list" />}
        {attention.data && <AttentionList items={attention.data.questions} />}
      </Section>

      <Section
        title="Category questions"
        hint={
          health.data
            ? `Runway is how long the heaviest 10% of players would last at the pace of the busiest 10%: unseen questions left divided by answers a day, over the last ${health.data.windowDays} days. Refill below ${health.data.runwayTargetDays} days.`
            : undefined
        }
      >
        {health.isPending && <Skeleton className="h-64 w-full" />}
        {health.isError && <ErrorBanner error={health.error} onRetry={() => void health.refetch()} title="Couldn't load pool health" />}
        {health.data && <CategoryRows categories={health.data.categories} />}
      </Section>

      <Section
        title="Daily Challenge reserve"
        hint={
          health.data
            ? `A set uses ${health.data.daily.map((d) => `${d.perDay} ${d.level}`).join(', ')} (it follows the questions-per-day setting). Aim for ${health.data.reuseTargetDays} days before a question repeats.`
            : undefined
        }
      >
        {health.isPending && <Skeleton className="h-32 w-full" />}
        {health.data && <DailyReserve health={health.data} />}
        {health.data && health.data.daily.some((d) => d.status !== 'ok') && (
          <div className="mt-3">
            <Notice tone="warning">Reserve more questions for the Daily Challenge (the “Daily pool” switch on a question) to widen the gap before they repeat.</Notice>
          </div>
        )}
      </Section>
    </div>
  );
}
