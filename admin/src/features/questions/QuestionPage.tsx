import type { ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { QuestionDetail, Report } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { Badge, DifficultyBadge, StatusBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { QuestionPicture } from '@/components/QuestionPicture';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, Notice, Skeleton } from '@/components/feedback';
import { isApiError } from '@/lib/errors';
import { userLabel } from '@/lib/format';
import { useResolveReport } from '../reports/useResolveReport';
import { PlayerPreview } from './PlayerPreview';
import { categoryName, useCategories, useQuestion } from './queries';
import { RevisionHistory } from './RevisionHistory';
import { WorkflowActions } from './WorkflowActions';
import { canEdit } from './workflow';

export const REASON_LABEL: Record<Report['reason'], string> = {
  wrong_answer: 'Wrong answer',
  typo: 'Typo',
  unclear: 'Unclear',
  offensive: 'Offensive',
  other: 'Other',
};

function Pair({ label, en, am, correct }: { label: string; en: string; am: string; correct?: boolean }) {
  return (
    <div className={`rounded-md border px-3 py-2 ${correct ? 'border-green-300 bg-green-50' : 'border-slate-200 bg-white'}`}>
      <div className="mb-1 flex items-center gap-2 text-xs font-medium text-slate-500">
        {label}
        {correct && <Badge tone="green">✓ Correct answer</Badge>}
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <p lang="en" className="text-sm text-slate-900">
          {en}
        </p>
        <p lang="am" className="text-sm text-slate-900">
          {am}
        </p>
      </div>
    </div>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-sm text-slate-900">{children}</dd>
    </div>
  );
}

const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((100 * part) / whole)}%` : '–');

/** How the game treats the question: the level it is served at, its tags, and what players' answers say. */
function GameDetails({ question: q }: { question: QuestionDetail }) {
  const served = q.levelLocked || !q.measuredLevel ? q.difficulty : q.measuredLevel;
  const st = q.stats;
  return (
    <section aria-label="In the game" className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="mb-3 text-sm font-semibold text-slate-900">In the game</h2>
      <dl className="grid grid-cols-2 gap-3">
        <Meta label="Served as">
          <DifficultyBadge difficulty={served} />
          {q.levelLocked && <span className="ml-1 text-xs text-slate-500">locked</span>}
        </Meta>
        <Meta label="Editor's level">{q.difficulty}</Meta>
        <Meta label="Measured level">{q.measuredLevel ?? 'not enough answers yet'}</Meta>
        <Meta label="Tags">{q.tags.length ? q.tags.join(', ') : '–'}</Meta>
        <Meta label="Group">{q.groupId ?? '–'}</Meta>
        <Meta label="Expires">
          <DateTime value={q.expiresAt} />
        </Meta>
        <Meta label="Last in a daily set">{q.lastDailyDay ?? '–'}</Meta>
      </dl>
      <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">What players' answers say</h3>
      {st ? (
        <dl className="grid grid-cols-2 gap-3">
          <Meta label="Shown">{st.shown}</Meta>
          <Meta label="Answered">{st.answered}</Meta>
          <Meta label="Right first time">
            {percent(st.firstCorrect, st.firstAnswered)} <span className="text-xs text-slate-500">of {st.firstAnswered}</span>
          </Meta>
          <Meta label="Skipped">{percent(st.skips, st.shown)}</Meta>
          <Meta label="Average time (daily)">{st.avgMs > 0 ? `${(st.avgMs / 1000).toFixed(1)} s` : '–'}</Meta>
        </dl>
      ) : (
        <p className="text-sm text-slate-500">No one has seen this question yet.</p>
      )}
    </section>
  );
}

function OpenReports({ question }: { question: QuestionDetail }) {
  const resolve = useResolveReport();
  const editable = useCurrentUser();
  return (
    <section aria-label="Open reports" className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">Open reports ({question.reports.length})</h2>
        {canEdit(question.status, editable.role) && (
          <Link to={`/questions/${question.id}/edit`}>
            <Button size="sm">Edit question</Button>
          </Link>
        )}
      </div>
      {question.reports.length === 0 ? (
        <p className="text-sm text-slate-500">No open reports.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {question.reports.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="amber">{REASON_LABEL[r.reason]}</Badge>
                  <span className="text-slate-500">
                    {userLabel(r.userId)} · <DateTime value={r.createdAt} />
                  </span>
                </div>
                {r.note && <p className="mt-1 whitespace-pre-wrap text-slate-800">{r.note}</p>}
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="primary" disabled={resolve.isPending} onClick={() => resolve.mutate({ report: r, status: 'resolved' })}>
                  Resolve
                </Button>
                <Button size="sm" disabled={resolve.isPending} onClick={() => resolve.mutate({ report: r, status: 'dismissed' })}>
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function QuestionPage() {
  const { id } = useParams<{ id: string }>();
  const me = useCurrentUser();
  const [params] = useSearchParams();
  const query = useQuestion(id);
  const categories = useCategories();

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (query.isError) {
    if (isApiError(query.error, 'not_found')) {
      return (
        <EmptyState
          title="Question not found"
          action={
            <Link to="/questions">
              <Button>Back to questions</Button>
            </Link>
          }
        >
          There is no question with the ID "{id}".
        </EmptyState>
      );
    }
    return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} title="Couldn't load this question" />;
  }

  const q = query.data;
  const editable = canEdit(q.status, me.role);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <Link to="/questions" className="text-sm text-indigo-700 hover:underline">
          ← Questions
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-mono text-xl font-semibold text-slate-900">{q.id}</h1>
            <StatusBadge status={q.status} />
            <DifficultyBadge difficulty={q.difficulty} />
            {!q.levelLocked && q.measuredLevel && q.measuredLevel !== q.difficulty && (
              <Badge tone="blue" title="Players' answers say it is harder or easier than the editor thought">
                served as {q.measuredLevel}
              </Badge>
            )}
            {q.daily && <Badge tone="indigo">Daily pool</Badge>}
            {q.livePools?.map((p) => (
              <Link key={p.id} to={`/live-pools/${p.id}`}>
                <Badge tone="purple" title="Only played in live rooms">
                  Live pool: {p.name}
                </Badge>
              </Link>
            ))}
            <span className="text-sm text-slate-500">{categoryName(categories.data, q.category)}</span>
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {editable ? (
              <Link to={`/questions/${q.id}/edit`}>
                <Button>Edit question</Button>
              </Link>
            ) : (
              <p className="max-w-xs self-center text-xs text-slate-500">Only an admin can edit a {q.status} question.</p>
            )}
            <WorkflowActions question={q} />
          </div>
        </div>
      </div>

      {params.get('created') === '1' && q.status === 'draft' && (
        <Notice title="Question created as a draft">Review it below, then use “Submit for review” so a second person can approve it.
          {q.livePools?.map((p) => (
            <Link key={p.id} to={`/questions/new?pool=${p.id}`} className="ml-1 font-medium text-indigo-700 hover:underline">
              Write another for {p.name}
            </Link>
          ))}
        </Notice>
      )}
      {q.status === 'published' && me.role === 'admin' && (
        <Notice tone="warning">This question is live. Edits you save reach players immediately.</Notice>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <section aria-label="Content" className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <div className="grid grid-cols-1 gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 md:grid-cols-2">
              <span>English</span>
              <span lang="am">አማርኛ</span>
            </div>
            <Pair label="Question" en={q.text.en} am={q.text.am} />
            <QuestionPicture picture={q.picture} size="large" />
            {q.choices.map((c, i) => (
              <Pair key={i} label={i === 0 ? 'Choice 1' : `Choice ${i + 1}`} en={c.en} am={c.am} correct={i === 0} />
            ))}
            <Pair label="Fact (shown after answering)" en={q.fact.en} am={q.fact.am} />
          </section>
          <OpenReports question={q} />
          <RevisionHistory revisions={q.revisions} />
        </div>

        <div className="space-y-5">
          <PlayerPreview key={q.version} question={q} />
          <section aria-label="Details" className="rounded-lg border border-slate-200 bg-white p-4">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">Details</h2>
            <dl className="grid grid-cols-2 gap-3">
              <Meta label="Version">v{q.version}</Meta>
              <Meta label="Position">{q.ord}</Meta>
              <Meta label="Created by">{userLabel(q.createdBy)}</Meta>
              <Meta label="Last edited by">{userLabel(q.updatedBy)}</Meta>
              <Meta label="Approved by">{userLabel(q.reviewedBy)}</Meta>
              <Meta label="Created">
                <DateTime value={q.createdAt} />
              </Meta>
              <Meta label="Updated">
                <DateTime value={q.updatedAt} />
              </Meta>
              <Meta label="Published">
                <DateTime value={q.publishedAt} />
              </Meta>
            </dl>
          </section>
          <GameDetails question={q} />
        </div>
      </div>
    </div>
  );
}
