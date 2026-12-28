import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getSections, putSections, type SectionId, type Sections } from '@/api/sections';
import { Button } from '@/components/Button';
import { ErrorBanner, PageHeader, Skeleton } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';

interface Item {
  id: SectionId;
  label: string;
  /** What goes away when it is off. */
  hint: string;
}

/** In the order the app shows them. */
const PLAY: Item[] = [
  { id: 'daily', label: 'Daily Challenge', hint: "The big card at the top of Home. While it's off, the bot doesn't remind players to play." },
  { id: 'categories', label: 'Categories', hint: 'Topic Play, the hearts, flash cards and reviewing mistakes.' },
  { id: 'games', label: 'Games', hint: 'True or False Blitz, Word Game and the other puzzles, with their tab.' },
  { id: 'duels', label: 'Duels', hint: 'Playing one friend. Links to a duel open Home instead.' },
  { id: 'live', label: 'Live rooms', hint: "Playing together. While it's off, nobody can open or join a room in the app, admins included." },
  { id: 'street', label: 'Beat the Street', hint: 'The questions from the street videos.' },
];
const OTHER: Item[] = [
  { id: 'leaderboard', label: 'Leaderboard', hint: 'The ranking tab, with private leagues and the prizes page. Points still count.' },
  { id: 'ads', label: 'Banner ads', hint: 'The sponsor banner on Home and after answers. Ads that give a life stay.' },
];

/** Which parts of the app players see. Admins only. */
export function SectionsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const saved = useQuery({ queryKey: ['sections'], queryFn: getSections });
  const [draft, setDraft] = useState<Partial<Sections>>({}); // switches touched since the last save

  const save = useMutation({
    mutationFn: putSections,
    onSuccess: (next) => {
      qc.setQueryData(['sections'], next);
      setDraft({});
      toast.success('Saved. Players see it the next time they open the app or go to Home.');
    },
    onError: (err) => toast.error(friendlyMessage(err)),
  });

  const header = <PageHeader title="App sections" subtitle="Choose what players see in the app. Switching a part off hides it; nothing is deleted." />;
  if (saved.isError)
    return (
      <>
        {header}
        <ErrorBanner error={saved.error} onRetry={() => void saved.refetch()} />
      </>
    );
  if (!saved.data)
    return (
      <>
        {header}
        <Skeleton className="h-96 w-full max-w-2xl" />
      </>
    );

  const shown = { ...saved.data, ...draft };
  const nothingToPlay = PLAY.every((i) => !shown[i.id]);
  const changes = Object.fromEntries(Object.entries(draft).filter(([id, on]) => on !== saved.data[id as SectionId])) as Partial<Sections>;
  const changed = Object.keys(changes).length > 0;
  const toggle = (id: SectionId, on: boolean) => setDraft({ ...draft, [id]: on });

  const group = (title: string, items: Item[]) => (
    <fieldset className="rounded-lg border border-slate-200 bg-white" disabled={save.isPending}>
      <legend className="sr-only">{title}</legend>
      <p aria-hidden className="border-b border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-900">
        {title}
      </p>
      <ul className="divide-y divide-slate-100">
        {items.map((i) => (
          <li key={i.id}>
            <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
              <input
                type="checkbox"
                role="switch"
                className="mt-0.5 size-4"
                aria-label={i.label}
                aria-describedby={`section-${i.id}`}
                checked={shown[i.id]}
                onChange={(e) => toggle(i.id, e.target.checked)}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-slate-900">{i.label}</span>
                <span id={`section-${i.id}`} className="block text-xs text-slate-500">
                  {i.hint}
                </span>
              </span>
              <span className={`text-xs font-medium ${shown[i.id] ? 'text-green-700' : 'text-slate-500'}`}>{shown[i.id] ? 'Shown' : 'Hidden'}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );

  return (
    <>
      {header}
      <form
        className="max-w-2xl space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !nothingToPlay) save.mutate(changes);
        }}
      >
        {group('Things to play', PLAY)}
        {group('Everything else', OTHER)}
        {nothingToPlay && (
          <p role="alert" className="text-sm text-red-600">
            Leave at least one thing to play on.
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={!changed || nothingToPlay} loading={save.isPending}>
            Save
          </Button>
          {changed && <Button onClick={() => setDraft({})}>Undo changes</Button>}
        </div>
      </form>
    </>
  );
}
