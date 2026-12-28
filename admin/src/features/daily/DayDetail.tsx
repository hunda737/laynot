import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { approveDay, autofillDay, getDay, replaceDay } from '@/api/daily';
import type { DayView, Question } from '@/api/types';
import { Badge, DifficultyBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { QuestionPicture } from '@/components/QuestionPicture';
import { ConfirmDialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, Notice, Skeleton } from '@/components/feedback';
import { Input } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { addDays, isValidDay, todayEAT } from '@/lib/eat';
import { friendlyMessage } from '@/lib/errors';
import { categoryName, useCategories } from '../questions/queries';
import { dayLabel, playersWillSeeUnavailable, statusBadge } from './dayStatus';
import { PickDialog } from './PickDialog';

interface DayDetailProps {
  day: string;
  onDay: (day: string) => void;
}

function DayNav({ day, onDay }: DayDetailProps) {
  const today = todayEAT();
  return (
    <div className="mb-4 flex flex-wrap items-end gap-2">
      <Button aria-label="Previous day" onClick={() => onDay(addDays(day, -1))}>
        ‹
      </Button>
      <div className="w-44">
        <Input label="Day" type="date" value={day} onChange={(e) => isValidDay(e.target.value) && onDay(e.target.value)} />
      </div>
      <Button aria-label="Next day" onClick={() => onDay(addDays(day, 1))}>
        ›
      </Button>
      <Button onClick={() => onDay(today)} disabled={day === today}>
        Today
      </Button>
    </div>
  );
}

/** How the picks compare with what the day aims for: 2 of 4 easy, and so on. */
function MixSummary({ data }: { data: DayView }) {
  return (
    <ul aria-label="Mix" className="mb-3 flex flex-wrap gap-2 text-xs">
      {data.mix.map((m) => {
        const got = data.items.filter((i) => i.level === m.level).length;
        const tone = got === m.count ? 'green' : got > m.count ? 'amber' : 'slate';
        return (
          <li key={m.level}>
            <Badge tone={tone}>
              {m.level} {got}/{m.count}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

interface RowProps {
  index: number;
  last: boolean;
  level: DayView['items'][number]['level'];
  question: Question;
  editable: boolean;
  onRemove: () => void;
  onMove: (by: -1 | 1) => void;
}

function QuestionRow({ index, last, level, question: q, editable, onRemove, onMove }: RowProps) {
  const categories = useCategories();
  return (
    <li className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex size-6 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">{index + 1}</span>
        <DifficultyBadge difficulty={level} />
        <span className="text-xs text-slate-500">{categoryName(categories.data, q.category)}</span>
        <Link to={`/questions/${q.id}`} className="font-mono text-sm text-indigo-700 hover:underline">
          {q.id}
        </Link>
        {q.tags.length > 0 && <span className="text-xs text-slate-500">{q.tags.join(', ')}</span>}
        {q.status !== 'published' && <Badge tone="red">{q.status}</Badge>}
        <span className="ml-auto text-xs text-slate-500">{q.lastDailyDay ? `last in a daily set ${q.lastDailyDay}` : 'never used'}</span>
        {editable && (
          <span className="flex gap-1">
            <Button size="sm" aria-label={`Move ${q.id} up`} disabled={index === 0} onClick={() => onMove(-1)}>
              ↑
            </Button>
            <Button size="sm" aria-label={`Move ${q.id} down`} disabled={last} onClick={() => onMove(1)}>
              ↓
            </Button>
            <Button size="sm" aria-label={`Remove ${q.id}`} onClick={onRemove}>
              Remove
            </Button>
          </span>
        )}
      </div>
      <QuestionPicture picture={q.picture} />
      <p className="text-sm font-medium text-slate-900">{q.text.en}</p>
      <p lang="am" className="text-sm text-slate-600">
        {q.text.am}
      </p>
      <p className="mt-2 text-sm">
        <span className="text-xs font-semibold uppercase tracking-wide text-green-700">Answer </span>
        {q.choices[0].en} <span lang="am" className="text-slate-600">/ {q.choices[0].am}</span>
      </p>
    </li>
  );
}

/**
 * One day of the schedule. The editor picks the questions, orders them (the order is the difficulty ramp
 * players get), and approves the day. Nothing is filled in unless they ask for it.
 */
export function DayDetail({ day, onDay }: DayDetailProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState<'clear' | 'autofill' | null>(null);
  const query = useQuery({ queryKey: ['daily', day], queryFn: () => getDay(day) });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['daily-schedule'] });
    void qc.invalidateQueries({ queryKey: ['daily', day] });
    void qc.invalidateQueries({ queryKey: ['daily-candidates'] });
  };
  const onError = (err: unknown) => {
    toast.error(friendlyMessage(err));
    refresh(); // the day may have been played or changed by someone else meanwhile
  };

  const save = useMutation({
    mutationFn: ({ ids }: { ids: string[]; done?: string }) => replaceDay(day, ids),
    onSuccess: (_v, { done }) => {
      if (done) toast.success(done);
      setPicking(false);
      setConfirm(null);
      refresh();
    },
    onError,
  });
  const approve = useMutation({
    mutationFn: () => approveDay(day),
    onSuccess: () => {
      toast.success(`${dayLabel(day)} approved. Players can play it.`);
      refresh();
    },
    onError,
  });
  const autofill = useMutation({
    mutationFn: () => autofillDay(day),
    onSuccess: () => {
      toast.success(`${dayLabel(day)} filled in. Review it, then approve.`);
      setConfirm(null);
      refresh();
    },
    onError: (err) => {
      setConfirm(null);
      onError(err);
    },
  });

  const data = query.data;
  const ids = data?.items.map((i) => i.question.id) ?? [];
  const busy = approve.isPending || save.isPending || autofill.isPending;
  const editable = !!data && !data.frozen;
  const full = !!data && data.items.length >= data.target;
  const today = todayEAT();

  const move = (i: number, by: -1 | 1) => {
    const next = [...ids];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    save.mutate({ ids: next });
  };

  return (
    <section aria-label={`Day ${day}`} className="min-w-0">
      <DayNav day={day} onDay={onDay} />

      {query.isPending && (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-8 w-48" />
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} title="Couldn't load this day" />}

      {data && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-slate-900">
              Laynot #{data.number} <span className="font-normal text-slate-500">· {dayLabel(data.day)}</span>
            </h2>
            <Badge tone={statusBadge(data).tone}>{statusBadge(data).label}</Badge>
            <span className="text-sm text-slate-500">
              {data.items.length} of {data.target} picked
            </span>
            {data.attempts > 0 && <span className="text-sm text-slate-500">{data.attempts} {data.attempts === 1 ? 'player has' : 'players have'} started it</span>}
          </div>

          {editable && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => setPicking(true)} disabled={busy || full}>
                Add questions…
              </Button>
              {data.status !== 'approved' && !full && (
                <Button onClick={() => setConfirm('autofill')} disabled={busy} title="Picks the rest for you from the daily reserve. You still review and approve it.">
                  Auto-fill empty places
                </Button>
              )}
              {data.items.length > 0 && (
                <Button onClick={() => setConfirm('clear')} disabled={busy}>
                  Clear day
                </Button>
              )}
              {data.status === 'draft' && (
                <Button
                  className="ml-auto"
                  variant="primary"
                  onClick={() => approve.mutate()}
                  loading={approve.isPending}
                  disabled={busy || data.items.length !== data.target}
                  title={data.items.length !== data.target ? `A day needs ${data.target} questions to be approved` : undefined}
                >
                  Approve
                </Button>
              )}
            </div>
          )}

          {data.frozen && (
            <div className="mb-3">
              <Notice>{data.attempts > 0 ? 'Players have started this day, so it can no longer change.' : 'This day is over, so it can no longer change.'}</Notice>
            </div>
          )}
          {editable && playersWillSeeUnavailable(data, today, addDays(today, 1)) && (
            <div className="mb-3">
              <Notice tone="warning" title="Players will see “Daily Challenge unavailable”">
                {data.day === today ? 'Today' : 'Tomorrow'} isn't playable until it has {data.target} questions and is approved.
              </Notice>
            </div>
          )}
          {editable && data.status !== 'approved' && !playersWillSeeUnavailable(data, today, addDays(today, 1)) && (
            <div className="mb-3">
              <Notice>Pick {data.target} questions and approve the day to make it playable. Until then, players see it as unavailable.</Notice>
            </div>
          )}
          {editable && data.status === 'approved' && (
            <div className="mb-3">
              <Notice>Approved. Changing it sends it back to draft, and it has to be approved again.</Notice>
            </div>
          )}

          {data.warnings.length > 0 && (
            <div className="mb-3">
              <Notice tone="warning" title="Worth a look">
                <ul className="list-disc pl-5">
                  {data.warnings.map((w, i) => (
                    <li key={`${w.code}-${i}`}>{w.message}</li>
                  ))}
                </ul>
              </Notice>
            </div>
          )}

          {data.items.length > 0 && <MixSummary data={data} />}

          {data.items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white">
              <EmptyState title="Nothing picked for this day yet">
                {editable ? 'Add questions from the daily reserve, or let it fill the day in and review the result.' : 'No questions were picked for this day.'}
              </EmptyState>
            </div>
          ) : (
            <ol className="space-y-3">
              {data.items.map(({ level, question }, i) => (
                <QuestionRow
                  key={question.id}
                  index={i}
                  last={i === data.items.length - 1}
                  level={level}
                  question={question}
                  editable={editable && !busy}
                  onRemove={() => save.mutate({ ids: ids.filter((id) => id !== question.id), done: `${question.id} removed` })}
                  onMove={(by) => move(i, by)}
                />
              ))}
            </ol>
          )}

          {picking && (
            <PickDialog
              day={day}
              room={Math.max(data.target - data.items.length, 0)}
              busy={save.isPending}
              onClose={() => setPicking(false)}
              onAdd={(picked) => save.mutate({ ids: [...ids, ...picked.map((q) => q.id)], done: `${picked.length} added` })}
            />
          )}
        </>
      )}

      <ConfirmDialog
        open={confirm === 'clear'}
        title="Clear this day?"
        message="Every question is taken off this day. They go back to the daily reserve."
        confirmLabel="Clear day"
        danger
        loading={save.isPending}
        onConfirm={() => save.mutate({ ids: [], done: `${dayLabel(day)} cleared` })}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'autofill'}
        title="Auto-fill the empty places?"
        message="Keeps what you picked and fills the rest from the daily reserve, spread over the difficulty levels. It stays a draft: you still review it and approve it."
        confirmLabel="Auto-fill"
        loading={autofill.isPending}
        onConfirm={() => autofill.mutate()}
        onCancel={() => setConfirm(null)}
      />
    </section>
  );
}
