import { z } from 'zod';
import type { Content, Localized } from '@/api/types';

// These rules mirror backend/internal/question/model.go (Content.Normalize and Content.Validate).
// The server trims whitespace first, counts characters as code points, and treats two choices as
// the same when they match case-insensitively within a language.

export const LIMITS = { text: 300, choice: 120, fact: 500 } as const;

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
    text: localized(LIMITS.text),
    choices: z.tuple([localized(LIMITS.choice), localized(LIMITS.choice), localized(LIMITS.choice), localized(LIMITS.choice)]),
    fact: localized(LIMITS.fact),
  })
  .superRefine((value, ctx) => {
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
  text: { en: '', am: '' },
  choices: [
    { en: '', am: '' },
    { en: '', am: '' },
    { en: '', am: '' },
    { en: '', am: '' },
  ],
  fact: { en: '', am: '' },
};

export function toFormValues(q: Content): QuestionFormValues {
  return {
    category: q.category,
    difficulty: q.difficulty,
    daily: q.daily,
    text: { ...q.text },
    choices: q.choices.map((c) => ({ ...c })) as QuestionFormValues['choices'],
    fact: { ...q.fact },
  };
}

const trimLoc = (l: Localized): Localized => ({ en: l.en.trim(), am: l.am.trim() });

/** What the server will store: every string trimmed. */
export function normalizeContent(v: Content | QuestionFormValues): Content {
  return {
    category: v.category.trim(),
    difficulty: v.difficulty,
    daily: v.daily,
    text: trimLoc(v.text),
    choices: v.choices.map(trimLoc) as Content['choices'],
    fact: trimLoc(v.fact),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The top-level fields that differ, for a PATCH. Empty means nothing changed. */
export function diffContent(base: Content, current: Content | QuestionFormValues): Partial<Content> {
  const a = normalizeContent(base);
  const b = normalizeContent(current);
  const patch: Partial<Content> = {};
  if (a.category !== b.category) patch.category = b.category;
  if (a.difficulty !== b.difficulty) patch.difficulty = b.difficulty;
  if (a.daily !== b.daily) patch.daily = b.daily;
  if (!same(a.text, b.text)) patch.text = b.text;
  if (!same(a.choices, b.choices)) patch.choices = b.choices;
  if (!same(a.fact, b.fact)) patch.fact = b.fact;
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
      if (/^difficulty\b/.test(part)) return [{ path: 'difficulty', message: tidy(part.replace(/^difficulty\s*/, '')) }];
      return [{ path: null, message: part }];
    });
}
