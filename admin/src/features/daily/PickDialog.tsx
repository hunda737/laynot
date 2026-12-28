import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getCandidates } from '@/api/daily';
import type { Candidate, Difficulty } from '@/api/types';
import { Badge, DifficultyBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { QuestionPicture } from '@/components/QuestionPicture';
import { Dialog } from '@/components/Dialog';
import { ErrorBanner, Skeleton } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';
import { categoryName, useCategories } from '../questions/queries';

const PAGE_SIZE = 30;

interface PickDialogProps {
  day: string;
  /** How many more questions the day can take. */
  room: number;
  busy: boolean;
  onAdd: (picked: Candidate[]) => void;
  onClose: () => void;
}

const servedLevel = (q: Candidate): Difficulty => (q.measuredLevel && !q.levelLocked ? q.measuredLevel : q.difficulty);

/**
 * Pick questions for a day from the daily reserve: the questions flagged for the Daily Challenge when they
 * were added, published, and not in another day. Never-used and longest-unused come first.
 */
export function PickDialog({ day, room, busy, onAdd, onClose }: PickDialogProps) {
  const categories = useCategories();
  const [level, setLevel] = useState<Difficulty | ''>('');
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<string, Candidate>>(new Map());
  const [search, setSearch] = useDebouncedSearch(query, (q) => {
    setQuery(q);
    setPage(1);
  });

  const list = useQuery({
    queryKey: ['daily-candidates', day, level, category, query, page],
    queryFn: () => getCandidates(day, { level: level || undefined, category: category || undefined, q: query || undefined, page }),
    placeholderData: (prev) => prev,
  });
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const full = selected.size >= room;

  function toggle(q: Candidate) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(q.id)) next.delete(q.id);
      else if (next.size < room) next.set(q.id, q);
      return next;
    });
  }

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      dismissible={!busy}
      title="Add questions to this day"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" disabled={selected.size === 0} loading={busy} onClick={() => onAdd([...selected.values()])}>
            Add {selected.size > 0 ? selected.size : ''} {selected.size === 1 ? 'question' : 'questions'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-slate-600">
        These are the questions reserved for the Daily Challenge. You can add {room} more to this day.
        {data && (
          <>
            {' '}
            Available: {data.counts.easy} easy, {data.counts.medium} medium, {data.counts.hard} hard.
          </>
        )}
      </p>
      {data && data.pending > 0 && (
        <p className="mb-3 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-indigo-900">
          {data.pending} more {data.pending === 1 ? 'question is' : 'questions are'} reserved for the Daily Challenge but not published yet, so {data.pending === 1 ? 'it' : 'they'} can't be picked until approved.
        </p>
      )}

      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Input label="Search" type="search" placeholder="Question text or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select
          label="Level"
          value={level}
          onChange={(e) => {
            setLevel(e.target.value as Difficulty | '');
            setPage(1);
          }}
        >
          <option value="">Any level</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <Select
          label="Category"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All categories</option>
          {categories.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name.en}
            </option>
          ))}
        </Select>
      </div>

      {list.isPending && <Skeleton className="h-48 w-full" />}
      {list.isError && !data && <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load questions" />}
      {data && data.questions.length === 0 && (
        <p className="rounded-md border border-slate-200 px-3 py-6 text-center text-slate-500">
          Nothing matches. Reserve more questions for the Daily Challenge when you add them.
        </p>
      )}
      {data && data.questions.length > 0 && (
        <ul className={`max-h-96 space-y-2 overflow-y-auto ${list.isPlaceholderData ? 'opacity-60' : ''}`} aria-label="Questions to pick from">
          {data.questions.map((q) => {
            const checked = selected.has(q.id);
            return (
              <li key={q.id} className="rounded-md border border-slate-200">
                <label className={`flex cursor-pointer items-start gap-3 px-3 py-2 ${!checked && full ? 'cursor-not-allowed opacity-60' : ''}`}>
                  <input
                    type="checkbox"
                    className="mt-1 size-4 rounded border-slate-300"
                    checked={checked}
                    disabled={!checked && full}
                    onChange={() => toggle(q)}
                    aria-label={`Select ${q.id}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono">{q.id}</span>
                      <DifficultyBadge difficulty={servedLevel(q)} />
                      <span>{categoryName(categories.data, q.category)}</span>
                      <span>{q.lastDailyDay ? `last used ${q.lastDailyDay}` : 'never used'}</span>
                      {q.released && (
                        <Badge tone="amber" title={`It has been in category play since its last daily day. ${q.playersSeen} ${q.playersSeen === 1 ? 'player has' : 'players have'} seen it.`}>
                          In category play · {q.playersSeen} seen
                        </Badge>
                      )}
                    </span>
                    {q.picture && (
                      <span className="mt-1 flex items-center gap-2 text-xs font-medium text-slate-700">
                        <QuestionPicture picture={q.picture} size="thumb" />
                        Answer: {q.choices[0].en}
                      </span>
                    )}
                    <span className="mt-0.5 block text-sm text-slate-900">{q.text.en}</span>
                    <span lang="am" className="block text-xs text-slate-500">
                      {q.text.am}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {data && data.total > PAGE_SIZE && (
        <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
          <span>
            Page {page} of {pages} · {data.total} questions
          </span>
          <span className="flex gap-2">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </span>
        </div>
      )}
    </Dialog>
  );
}
