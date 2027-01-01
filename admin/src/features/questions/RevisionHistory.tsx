import { useState } from 'react';
import type { Revision, RevisionAction } from '@/api/types';
import { Badge } from '@/components/Badge';
import type { Tone } from '@/components/Badge';
import { DateTime } from '@/components/DateTime';
import { QuestionPicture } from '@/components/QuestionPicture';
import { userLabel } from '@/lib/format';
import { diffSnapshots } from './snapshotDiff';

const ACTION: Record<RevisionAction, { label: string; tone: Tone }> = {
  created: { label: 'Created', tone: 'blue' },
  edited: { label: 'Edited', tone: 'slate' },
  submitted: { label: 'Submitted', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  retired: { label: 'Retired', tone: 'red' },
  reopened: { label: 'Reopened', tone: 'blue' },
};

function Entry({ rev, prev }: { rev: Revision; prev: Revision | undefined }) {
  const [open, setOpen] = useState(false);
  const changes = prev ? diffSnapshots(prev.snapshot, rev.snapshot) : [];
  const a = ACTION[rev.action];
  const canExpand = prev ? changes.length > 0 : true;

  return (
    <li className="relative border-l-2 border-slate-200 pb-4 pl-4 last:pb-0">
      <span className="absolute -left-[5px] top-1.5 size-2 rounded-full bg-slate-400" aria-hidden />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={a.tone}>{a.label}</Badge>
        <span className="text-slate-500">v{rev.version}</span>
        <span className="text-slate-700">{userLabel(rev.actorId)}</span>
        <span className="text-slate-500">
          <DateTime value={rev.createdAt} />
        </span>
      </div>
      {rev.note && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900">“{rev.note}”</p>}
      {canExpand ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="mt-1 text-xs font-medium text-indigo-700 hover:underline max-lg:min-h-11">
          {open ? 'Hide' : prev ? `Show ${changes.length} change${changes.length === 1 ? '' : 's'}` : 'Show content'}
        </button>
      ) : (
        <p className="mt-1 text-xs text-slate-400">No content changes</p>
      )}
      {open && (
        <div className="mt-2 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
          {prev ? (
            changes.map((c) => c.picture ? (
              <div key={c.label}>
                <p className="text-xs font-medium text-slate-500">{c.label}</p>
                <div className="mt-1 flex items-center gap-2">
                  <QuestionPicture picture={c.before} />
                  {!c.before && <span>(none)</span>}
                  <span aria-label="changed to">→</span>
                  <QuestionPicture picture={c.after} />
                  {!c.after && <span>(none)</span>}
                </div>
              </div>
            ) : (
              <div key={c.label}>
                <p className="text-xs font-medium text-slate-500">{c.label}</p>
                <p lang={c.lang} className="whitespace-pre-wrap rounded bg-red-50 px-2 py-0.5 text-red-900 line-through decoration-red-300">
                  {c.before || '(empty)'}
                </p>
                <p lang={c.lang} className="mt-0.5 whitespace-pre-wrap rounded bg-green-50 px-2 py-0.5 text-green-900">
                  {c.after || '(empty)'}
                </p>
              </div>
            ))
          ) : (
            <Snapshot rev={rev} />
          )}
        </div>
      )}
    </li>
  );
}

/** The first revision has nothing to compare with, so show what it started as. */
function Snapshot({ rev }: { rev: Revision }) {
  const s = rev.snapshot;
  return (
    <dl className="space-y-1.5">
      <Row label="Category / difficulty" value={`${s.category} · ${s.difficulty}${s.daily ? ' · Daily pool' : ''}`} />
      <Row label="Question" value={s.text.en} sub={s.text.am} />
      {s.choices.map((c, i) => (
        <Row key={i} label={i === 0 ? 'Correct answer' : `Wrong answer ${i}`} value={c.en} sub={c.am} />
      ))}
      <Row label="Fact" value={s.fact.en} sub={s.fact.am} />
      <QuestionPicture picture={s.picture} />
    </dl>
  );
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd>
        {value}
        {sub && (
          <span lang="am" className="block text-slate-600">
            {sub}
          </span>
        )}
      </dd>
    </div>
  );
}

/** Newest first, as the API returns it (up to 50). Each entry compares with the one before it in time. */
export function RevisionHistory({ revisions }: { revisions: Revision[] }) {
  return (
    <section aria-label="Revision history" className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="mb-3 text-sm font-semibold text-slate-900">History</h2>
      {revisions.length === 0 ? (
        <p className="text-sm text-slate-500">No history yet.</p>
      ) : (
        <ol>
          {revisions.map((rev, i) => (
            <Entry key={rev.id} rev={rev} prev={revisions[i + 1]} />
          ))}
        </ol>
      )}
      {revisions.length >= 50 && <p className="mt-3 text-xs text-slate-400">Showing the latest 50 entries.</p>}
    </section>
  );
}
