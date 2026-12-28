import { z } from 'zod';
import type { Content, Localized } from '@/api/types';

// These rules mirror backend/internal/question/model.go (Content.Normalize and Content.Validate).
// The server trims whitespace first, counts characters as code points, and treats two choices as
// the same when they match case-insensitively within a language.

export const LIMITS = { text: 300, choice: 120, fact: 500, tags: 8, tag: 40, group: 64 } as const;

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;

/** Length as the server counts it (code points), so an emoji or Ethiopic syllable is one. */
export function codePoints(s: string): number {
  return [...s].length;
}

function bounded(max: number) {
  return z
    .string()
    .trim()
    .min(1, 'Required')
    .refine((s) => codePoints(s) <= max, { message: `Longer than ${max} characters` });
}

const localized = (max: number) => z.object({ en: bounded(max), am: bounded(max) });

export const questionSchema = z
  .object({
    category: z.string().trim().min(1, 'Choose a category'),
    difficulty: z.enum(DIFFICULTIES, { message: 'Choose a difficulty' }),
    daily: z.boolean(),
    // The first tag is the subtopic. The server lower-cases and de-duplicates them.
    tags: z
      .array(z.string().trim().min(1).refine((t) => codePoints(t) <= LIMITS.tag, { message: `A tag is longer than ${LIMITS.tag} characters` }))
      .max(LIMITS.tags, `At most ${LIMITS.tags} tags`),
    groupId: z.string().trim().refine((s) => codePoints(s) <= LIMITS.group, { message: `Longer than ${LIMITS.group} characters` }),
    expiresAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
      .nullable(),
    levelLocked: z.boolean(),
    text: localized(LIMITS.text),
    choices: z.tuple([localized(LIMITS.choice), localized(LIMITS.choice), localized(LIMITS.choice), localized(LIMITS.choice)]),
    fact: localized(LIMITS.fact),
    picture: z.string(),
  })
  .superRefine((value, ctx) => {
    if (value.category === 'flags' && !value.picture) {
      ctx.addIssue({ code: 'custom', path: ['picture'], message: 'A flag question needs a picture' });
    }
    // Duplicates are checked per language. Blank choices are left to the "Required" rule.
    for (const lang of ['en', 'am'] as const) {
      const seen = new Set<string>();
      value.choices.forEach((choice, i) => {
        const s = choice[lang].trim().toLowerCase();
        if (!s) return;
        if (seen.has(s)) {
          ctx.addIssue({ code: 'custom', path: ['choices', i, lang], message: 'Repeats another choice' });
        }
        seen.add(s);
      });
    }
  });

export type QuestionFormValues = z.infer<typeof questionSchema>;

export const EMPTY_FORM: QuestionFormValues = {
  category: '',
  // Starts unset so the editor has to choose. The schema rejects it until they do.
  difficulty: '' as QuestionFormValues['difficulty'],
  daily: false,
  tags: [],
  groupId: '',
  expiresAt: null,
  levelLocked: false,
  text: { en: '', am: '' },
  choices: [
    { en: '', am: '' },
    { en: '', am: '' },
    { en: '', am: '' },
    { en: '', am: '' },
  ],
  fact: { en: '', am: '' },
  picture: '',
};

/** A question as the server returns it, or the editable content: groupId and expiresAt may be null in the first. */
export type ContentLike = Omit<Content, 'groupId' | 'expiresAt'> & { groupId: string | null; expiresAt: string | null };

export function toFormValues(q: ContentLike): QuestionFormValues {
  return {
    category: q.category,
    difficulty: q.difficulty,
    daily: q.daily,
    tags: [...q.tags],
    groupId: q.groupId ?? '',
    expiresAt: q.expiresAt ? q.expiresAt.slice(0, 10) : null,
    levelLocked: q.levelLocked,
    text: { ...q.text },
    choices: q.choices.map((c) => ({ ...c })) as QuestionFormValues['choices'],
    fact: { ...q.fact },
    picture: q.picture ?? '',
  };
}

const trimLoc = (l: Localized): Localized => ({ en: l.en.trim(), am: l.am.trim() });

/** Lower-cased, trimmed and de-duplicated, keeping order (the first tag is the subtopic), as the server does. */
export function normalizeTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const tag = t.trim().toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** What the server will store: every string trimmed. */
export function normalizeContent(v: ContentLike | QuestionFormValues): Content {
  return {
    category: v.category.trim(),
    difficulty: v.difficulty,
    daily: v.daily,
    tags: normalizeTags(v.tags),
    groupId: (v.groupId ?? '').trim(),
    expiresAt: v.expiresAt ? v.expiresAt.slice(0, 10) : null,
    levelLocked: v.levelLocked,
    text: trimLoc(v.text),
    choices: v.choices.map(trimLoc) as Content['choices'],
    fact: trimLoc(v.fact),
    picture: v.picture ?? '',
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The top-level fields that differ, for a PATCH. Empty means nothing changed. */
export function diffContent(base: ContentLike, current: ContentLike | QuestionFormValues): Partial<Content> {
  const a = normalizeContent(base);
  const b = normalizeContent(current);
  const patch: Partial<Content> = {};
  if (a.category !== b.category) patch.category = b.category;
  if (a.difficulty !== b.difficulty) patch.difficulty = b.difficulty;
  if (a.daily !== b.daily) patch.daily = b.daily;
  if (!same(a.tags, b.tags)) patch.tags = b.tags;
  if (a.groupId !== b.groupId) patch.groupId = b.groupId;
  if (a.expiresAt !== b.expiresAt) patch.expiresAt = b.expiresAt;
  if (a.levelLocked !== b.levelLocked) patch.levelLocked = b.levelLocked;
  if (!same(a.text, b.text)) patch.text = b.text;
  if (!same(a.choices, b.choices)) patch.choices = b.choices;
  if (!same(a.fact, b.fact)) patch.fact = b.fact;
  if (a.picture !== b.picture) patch.picture = b.picture;
  return patch;
}

export interface FieldProblem {
  /** A react-hook-form path like "choices.2.am", or null when the message isn't tied to a field. */
  path: string | null;
  message: string;
}

function tidy(rest: string): string {
  if (rest === 'is required') return 'Required';
  const long = /^is longer than (\d+) characters$/.exec(rest);
  if (long) return `Longer than ${long[1]} characters`;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * Turn the server's `question_invalid` message ("text.en is required; choices[2].am is longer
 * than 120 characters") into per-field problems the form can show next to each input.
 */
export function parseServerErrors(message: string): FieldProblem[] {
  return message
    .split('; ')
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap<FieldProblem>((part) => {
      let m = /^(text|fact)\.(en|am) (.+)$/.exec(part);
      if (m) return [{ path: `${m[1]}.${m[2]}`, message: tidy(m[3]) }];
      m = /^choices\[(\d)\]\.(en|am) (.+)$/.exec(part);
      if (m) return [{ path: `choices.${m[1]}.${m[2]}`, message: tidy(m[3]) }];
      m = /^choices\[(\d)\] (repeats another choice)$/.exec(part);
      if (m) {
        // The server doesn't say which language repeated, so mark both.
        const [, index, rest] = m;
        return (['en', 'am'] as const).map((l) => ({ path: `choices.${index}.${l}`, message: tidy(rest) }));
      }
      if (/^category\b/.test(part)) return [{ path: 'category', message: tidy(part.replace(/^category\s*/, '')) }];
      if (/^picture\b/.test(part)) return [{ path: 'picture', message: tidy(part.replace(/^picture\s*(is (?=required))?/, '')) }];
      if (/^difficulty\b/.test(part)) return [{ path: 'difficulty', message: tidy(part.replace(/^difficulty\s*/, '')) }];
      return [{ path: null, message: part }];
    });
}
