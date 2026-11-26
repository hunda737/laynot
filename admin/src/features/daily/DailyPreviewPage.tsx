import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { getDailyPreview } from '@/api/daily';
import { Badge, DifficultyBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { EmptyState, ErrorBanner, Notice, PageHeader, Skeleton } from '@/components/feedback';
import { Input } from '@/components/fields';
import { addDays, isValidDay, todayEAT } from '@/lib/eat';

export function DailyPreviewPage() {
  const [params, setParams] = useSearchParams();
  const today = todayEAT();
  const requested = params.get('day') ?? '';
  const day = isValidDay(requested) ? requested : today;

  const setDay = (d: string) => setParams(d === today ? {} : { day: d }, { replace: true });

  const preview = useQuery({ queryKey: ['daily', day], queryFn: () => getDailyPreview(day) });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Daily Challenge" subtitle="What players get on a given day, in Addis Ababa time." />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Button aria-label="Previous day" onClick={() => setDay(addDays(day, -1))}>
          ‹
        </Button>
        <div className="w-44">
          <Input label="Day" type="date" value={day} onChange={(e) => isValidDay(e.target.value) && setDay(e.target.value)} />
        </div>
        <Button aria-label="Next day" onClick={() => setDay(addDays(day, 1))}>
          ›
        </Button>
        <Button onClick={() => setDay(today)} disabled={day === today}>
          Today
        </Button>
      </div>

      <div className="mb-4">
        <Notice>Changing which questions are in the Daily Challenge pool only affects days that haven't been served yet. A served day is frozen.</Notice>
      </div>

      {preview.isPending && (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-8 w-48" />
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {preview.isError && <ErrorBanner error={preview.error} onRetry={() => void preview.refetch()} title="Couldn't load this day" />}
      {preview.data && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-slate-900">Laynot #{preview.data.number}</h2>
            {preview.data.frozen ? <Badge tone="blue">Frozen — already served</Badge> : <Badge tone="amber">Preview — may change until served</Badge>}
            <span className="text-sm text-slate-500">{preview.data.items.length} questions</span>
          </div>

          {preview.data.items.length === 0 ? (
            <EmptyState title="No questions for this day">There aren't enough published questions in the Daily Challenge pool.</EmptyState>
          ) : (
            <ol className="space-y-3">
              {preview.data.items.map(({ order, question: q }, i) => (
                <li key={`${i}-${q.id}`} className="rounded-lg border border-slate-200 bg-white p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="flex size-6 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">{i + 1}</span>
                    <DifficultyBadge difficulty={q.difficulty} />
                    <Link to={`/questions/${q.id}`} className="font-mono text-sm text-indigo-700 hover:underline">
                      {q.id}
                    </Link>
                  </div>
                  <p className="text-sm font-medium text-slate-900">{q.text.en}</p>
                  <p lang="am" className="text-sm text-slate-600">
                    {q.text.am}
                  </p>
                  <ul className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
                    {order.map((choiceIndex, k) => {
                      const c = q.choices[choiceIndex];
                      const correct = choiceIndex === 0;
                      return (
                        <li key={k} className={`rounded-md border px-3 py-2 text-sm ${correct ? 'border-green-400 bg-green-50' : 'border-slate-200'}`}>
                          <div className="flex items-start gap-2">
                            <span className="mt-0.5 text-xs font-semibold text-slate-500">{'ABCD'[k]}</span>
                            <div className="min-w-0 flex-1">
                              <p>{c.en}</p>
                              <p lang="am" className="text-slate-600">
                                {c.am}
                              </p>
                            </div>
                            {correct && <Badge tone="green">✓ Correct</Badge>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
