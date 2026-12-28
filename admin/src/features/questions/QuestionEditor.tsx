import { useEffect, useMemo, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm, useWatch } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { listPools } from '@/api/livePools';
import { createQuestion, getQuestion, updateQuestion } from '@/api/questions';
import type { Question } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { BilingualField } from '@/components/BilingualField';
import { Button } from '@/components/Button';
import { ConfirmDialog, Dialog } from '@/components/Dialog';
import { ErrorBanner, Notice, PageHeader, Skeleton } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage, isApiError } from '@/lib/errors';
import { ChoicesEditor } from './ChoicesEditor';
import { PictureField } from './PictureField';
import { TagsField } from './TagsField';
import { categoryName, invalidateQuestions, useCategories, useQuestion } from './queries';
import {
  EMPTY_FORM,
  LIMITS,
  diffContent,
  normalizeContent,
  parseServerErrors,
  questionSchema,
  toFormValues,
} from './questionSchema';
import type { QuestionFormValues } from './questionSchema';
import { canEdit, readOnlyReason } from './workflow';

function ConflictDialog({ open, busy, onReload, onKeepMine }: { open: boolean; busy: boolean; onReload: () => void; onKeepMine: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={() => undefined}
      dismissible={false}
      title="Someone saved this question while you were editing"
      footer={
        <>
          <Button onClick={onReload} disabled={busy}>
            Reload their version
          </Button>
          <Button variant="primary" onClick={onKeepMine} loading={busy}>
            Keep my changes and save
          </Button>
        </>
      }
    >
      <p>Another editor changed this question after you opened it. Choose what to do:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>
          <strong>Reload their version</strong> throws away your edits and shows what was saved.
        </li>
        <li>
          <strong>Keep my changes</strong> saves what you edited on top of their version. Fields you didn't touch keep their changes. If you both edited the same field, yours wins.
        </li>
      </ul>
    </Dialog>
  );
}

/** Create (no `question`) or edit. The baseline is the version the form was loaded from. */
export function QuestionEditor({ question }: { question?: Question }) {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const categories = useCategories();

  const [baseline, setBaseline] = useState<Question | undefined>(question);
  const [saving, setSaving] = useState(false);
  // A new question can be written for one live pool, which keeps it out of every other game.
  const askedPool = Number(useSearchParams()[0].get('pool')) || null;
  const pools = useQuery({ queryKey: ['live-pools'], queryFn: listPools, enabled: !question });
  const [poolId, setPoolId] = useState<number | null>(question ? null : askedPool);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const allowLeave = useRef(false);

  const readOnly = !!baseline && !canEdit(baseline.status, me.role);

  const form = useForm<QuestionFormValues>({
    resolver: zodResolver(questionSchema),
    defaultValues: question ? toFormValues(question) : EMPTY_FORM,
    mode: 'onTouched',
  });
  const { register, handleSubmit, reset, setError, setValue, control, formState } = form;
  const errors = formState.errors;
  const values = useWatch({ control }) as QuestionFormValues;

  // "Unsaved" means different from what the server has, which is not what react-hook-form's isDirty tracks
  // (it resets its own baseline when we merge a conflicting version).
  const changes = useMemo(() => {
    if (!values?.text) return {};
    return baseline ? diffContent(baseline, values) : diffContent({ ...normalizeContent(EMPTY_FORM) }, values);
  }, [baseline, values]);
  const dirty = Object.keys(changes).length > 0;

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !allowLeave.current && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function showServerProblems(message: string) {
    const loose: string[] = [];
    for (const p of parseServerErrors(message)) {
      if (p.path) setError(p.path as FieldPath<QuestionFormValues>, { type: 'server', message: p.message });
      else loose.push(p.message);
    }
    setFormErrors(loose);
  }

  function leaveTo(path: string) {
    allowLeave.current = true;
    navigate(path);
  }

  /** Save `patch` on top of `base`. Returns true if it went through. */
  async function saveEdit(base: Question, patch: ReturnType<typeof diffContent>): Promise<void> {
    setSaving(true);
    setFormErrors([]);
    try {
      const saved = await updateQuestion(base.id, patch, base.version);
      toast.success(`${saved.id} saved`);
      if (saved.exposure) {
        toast.info(
          `${saved.exposure.players} ${saved.exposure.players === 1 ? 'player has' : 'players have'} already seen this question, so reserving it for the Daily Challenge gives them an edge on the leaderboard.`,
        );
      }
      invalidateQuestions(qc, saved.id);
      setBaseline(saved);
      reset(toFormValues(saved));
      leaveTo(`/questions/${saved.id}`);
    } catch (err) {
      if (isApiError(err, 'version_conflict')) setConflict(true);
      else if (isApiError(err, 'question_invalid')) showServerProblems(err.message);
      else toast.error(friendlyMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function onValid(raw: QuestionFormValues) {
    const content = normalizeContent(raw);
    if (!baseline) {
      setSaving(true);
      setFormErrors([]);
      try {
        const created = await createQuestion(content, poolId ?? undefined);
        toast.success(`${created.id} created as a draft`);
        invalidateQuestions(qc, created.id);
        leaveTo(`/questions/${created.id}?created=1`);
      } catch (err) {
        if (isApiError(err, 'question_invalid')) showServerProblems(err.message);
        else if (isApiError(err, 'category_invalid')) setError('category', { type: 'server', message: err.message });
        else toast.error(friendlyMessage(err));
      } finally {
        setSaving(false);
      }
      return;
    }
    const patch = diffContent(baseline, content);
    if (Object.keys(patch).length === 0) {
      toast.info('Nothing to save: no fields changed.');
      return;
    }
    await saveEdit(baseline, patch);
  }

  async function reloadTheirs() {
    if (!baseline) return;
    setSaving(true);
    try {
      const latest = await getQuestion(baseline.id);
      setBaseline(latest);
      reset(toFormValues(latest));
      setConflict(false);
      setFormErrors([]);
      toast.info(`Loaded version ${latest.version}`);
    } catch (err) {
      toast.error(friendlyMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function keepMine() {
    if (!baseline) return;
    setSaving(true);
    try {
      // What I changed, measured against the version I started from. Applying only this on top of
      // the latest version keeps their edits to fields I never touched.
      const mine = diffContent(baseline, normalizeContent(form.getValues()));
      const latest = await getQuestion(baseline.id);
      setBaseline(latest);
      setConflict(false);
      const merged = { ...normalizeContent(latest), ...mine };
      reset(toFormValues(merged));
      if (!canEdit(latest.status, me.role)) {
        toast.error(`This question is now ${latest.status}, so only an admin can change it.`);
        return;
      }
      if (Object.keys(diffContent(latest, merged)).length === 0) {
        toast.info('Their version already has your changes.');
        return;
      }
      setSaving(false);
      await saveEdit(latest, diffContent(latest, merged));
    } catch (err) {
      toast.error(friendlyMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const title = baseline ? `Edit ${baseline.id}` : 'New question';

  // A <select> can't hold a value whose option isn't there yet, so wait for the categories before
  // the form mounts. Otherwise a question's category would show as "Choose…" on a direct load.
  if (categories.isPending) {
    return (
      <div className="mx-auto max-w-5xl space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (categories.isError) {
    return <ErrorBanner error={categories.error} onRetry={() => void categories.refetch()} title="Couldn't load categories" />;
  }

  if (askedPool && !question) {
    if (pools.isPending) return <Skeleton className="mx-auto h-64 w-full max-w-5xl" />;
    // Never fall back to a general question when a live one was asked for.
    if (pools.isError) return <ErrorBanner error={pools.error} onRetry={() => void pools.refetch()} title="Couldn't load the live pools" />;
    if (!pools.data.some((p) => p.id === askedPool)) {
      return (
        <Notice tone="warning" title="That live pool no longer exists">
          <Link to="/live-pools" className="text-indigo-700 hover:underline">
            Back to the pools
          </Link>
        </Notice>
      );
    }
  }
  const pool = pools.data?.find((p) => p.id === poolId);

  return (
    <form onSubmit={(e) => void handleSubmit(onValid)(e)} noValidate className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={title}
        subtitle={baseline ? `Version ${baseline.version} · ${categoryName(categories.data, baseline.category)}` : 'Saved as a draft. You can submit it for review afterwards.'}
      >
        <Link to={baseline ? `/questions/${baseline.id}` : askedPool ? `/live-pools/${askedPool}` : '/questions'}>
          <Button>{readOnly ? 'Back' : 'Cancel'}</Button>
        </Link>
        {!readOnly && (
          <Button type="submit" variant="primary" loading={saving} disabled={baseline ? !dirty : false}>
            {baseline ? 'Save changes' : 'Create draft'}
          </Button>
        )}
      </PageHeader>

      {readOnly && baseline && <Notice title="Read-only">{readOnlyReason(baseline.status)}</Notice>}
      {!readOnly && baseline && (baseline.status === 'published' || baseline.status === 'retired') && (
        <Notice tone="warning">This question is {baseline.status}. As an admin you can edit it, and changes reach players immediately.</Notice>
      )}
      {formErrors.length > 0 && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <p className="font-medium">The server rejected this question:</p>
          <ul className="mt-1 list-disc pl-5">
            {formErrors.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      {!baseline && !!pools.data?.length && (
        <Select
          label="Where it is used"
          hint={pool ? 'Only in live rooms: never in Topic Play, practice, duels or the Daily Challenge.' : 'Choose a live pool to keep it for live rooms only.'}
          value={poolId ?? ''}
          onChange={(e) => {
            setPoolId(Number(e.target.value) || null);
            if (e.target.value) setValue('daily', false);
          }}
        >
          <option value="">General question bank</option>
          {pools.data.map((p) => (
            <option key={p.id} value={p.id}>
              Live pool: {p.name}
              {p.active ? ' (active)' : ''}
            </option>
          ))}
        </Select>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Select label="Category" disabled={readOnly} error={errors.category?.message} {...register('category')}>
          <option value="">Choose…</option>
          {categories.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name.en}
            </option>
          ))}
        </Select>
        <Select label="Difficulty" disabled={readOnly} error={errors.difficulty?.message} {...register('difficulty')}>
          <option value="">Choose…</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <div className="flex items-start">
          <label className="mt-6 flex items-start gap-2 text-sm font-medium text-slate-700">
            <input type="checkbox" role="switch" disabled={readOnly || poolId !== null} className="mt-0.5 size-4 rounded border-slate-300" {...register('daily')} />
            <span>
              Reserve for the Daily Challenge
              <span className="block text-xs font-normal text-slate-500">Kept out of category play until 30 days after it is used. Decide before it is published.</span>
            </span>
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Controller
          control={control}
          name="tags"
          render={({ field, fieldState }) => (
            <TagsField value={field.value} onChange={field.onChange} disabled={readOnly} error={fieldState.error?.message ?? errors.tags?.root?.message} />
          )}
        />
        <Input
          label="Group"
          hint="Shared by translations and near-duplicates, so a player never gets both."
          disabled={readOnly}
          error={errors.groupId?.message}
          {...register('groupId')}
        />
        <Controller
          control={control}
          name="expiresAt"
          render={({ field, fieldState }) => (
            <Input
              label="Expires"
              type="date"
              hint="Last day it may be served. Leave empty for never."
              disabled={readOnly}
              error={fieldState.error?.message}
              value={field.value ?? ''}
              onChange={(e) => field.onChange(e.target.value || null)}
            />
          )}
        />
        <div className="flex items-start">
          <label className="mt-6 flex items-start gap-2 text-sm font-medium text-slate-700">
            <input type="checkbox" role="switch" disabled={readOnly} className="mt-0.5 size-4 rounded border-slate-300" {...register('levelLocked')} />
            <span>
              Lock level
              <span className="block text-xs font-normal text-slate-500">Ignore what players' answers say about how hard it is.</span>
            </span>
          </label>
        </div>
      </div>

      <BilingualField
        label="Question"
        name="Question text"
        multiline
        max={LIMITS.text}
        readOnly={readOnly}
        enValue={values?.text?.en ?? ''}
        amValue={values?.text?.am ?? ''}
        enError={errors.text?.en?.message}
        amError={errors.text?.am?.message}
        enProps={register('text.en')}
        amProps={register('text.am')}
      />

      <Controller
        control={control}
        name="picture"
        render={({ field, fieldState }) => (
          <PictureField value={field.value} onChange={field.onChange} disabled={readOnly} error={fieldState.error?.message} />
        )}
      />

      <ChoicesEditor register={register} errors={errors} values={values?.choices ?? EMPTY_FORM.choices} readOnly={readOnly} />

      <BilingualField
        label="Fact (shown after answering)"
        name="Fact"
        multiline
        rows={4}
        max={LIMITS.fact}
        readOnly={readOnly}
        enValue={values?.fact?.en ?? ''}
        amValue={values?.fact?.am ?? ''}
        enError={errors.fact?.en?.message}
        amError={errors.fact?.am?.message}
        enProps={register('fact.en')}
        amProps={register('fact.am')}
      />

      <ConflictDialog open={conflict} busy={saving} onReload={() => void reloadTheirs()} onKeepMine={() => void keepMine()} />

      <ConfirmDialog
        open={blocker.state === 'blocked'}
        title="Discard unsaved changes?"
        message="You have changes that haven't been saved. If you leave now they will be lost."
        confirmLabel="Discard and leave"
        danger
        onConfirm={() => blocker.state === 'blocked' && blocker.proceed()}
        onCancel={() => blocker.state === 'blocked' && blocker.reset()}
      />
    </form>
  );
}

/** Route for /questions/:id/edit: load the question, then show the editor. */
export function QuestionEditPage() {
  const { id } = useParams<{ id: string }>();
  const query = useQuestion(id);
  if (query.isPending) {
    return (
      <div className="mx-auto max-w-5xl space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (query.isError) return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} title="Couldn't load this question" />;
  // The key restarts the form if the route switches to a different question.
  return <QuestionEditor key={query.data.id} question={query.data} />;
}
