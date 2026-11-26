import { describe, expect, it } from 'vitest';
import type { Content } from '@/api/types';
import { LIMITS, diffContent, normalizeContent, parseServerErrors, questionSchema, toFormValues } from './questionSchema';
import type { QuestionFormValues } from './questionSchema';
import { makeQuestion } from '@/test/fixtures';

function valid(over: Partial<QuestionFormValues> = {}): QuestionFormValues {
  return { ...toFormValues(makeQuestion()), ...over };
}

/** The issue paths as dotted strings, e.g. "choices.2.am". */
function problems(v: QuestionFormValues): Record<string, string> {
  const r = questionSchema.safeParse(v);
  if (r.success) return {};
  return Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('questionSchema mirrors the server rules', () => {
  it('accepts a complete question', () => {
    expect(questionSchema.safeParse(valid()).success).toBe(true);
  });

  it('requires every English and Amharic field', () => {
    const v = valid({
      text: { en: '', am: '' },
      fact: { en: ' ', am: '' },
      choices: [
        { en: '', am: 'a' },
        { en: 'b', am: '' },
        { en: 'c', am: 'c' },
        { en: 'd', am: 'd' },
      ],
    });
    expect(problems(v)).toEqual({
      'text.en': 'Required',
      'text.am': 'Required',
      'fact.en': 'Required',
      'fact.am': 'Required',
      'choices.0.en': 'Required',
      'choices.1.am': 'Required',
    });
  });

  it('requires a category and a difficulty', () => {
    const p = problems(valid({ category: '  ', difficulty: '' as QuestionFormValues['difficulty'] }));
    expect(p.category).toBeDefined();
    expect(p.difficulty).toBeDefined();
  });

  it('allows exactly the limit and rejects one over: text 300, choice 120, fact 500', () => {
    const at = valid({
      text: { en: 'x'.repeat(LIMITS.text), am: 'x'.repeat(LIMITS.text) },
      fact: { en: 'x'.repeat(LIMITS.fact), am: 'x'.repeat(LIMITS.fact) },
    });
    expect(problems(at)).toEqual({});

    const over = valid({
      text: { en: 'x'.repeat(301), am: 'x' },
      fact: { en: 'x', am: 'x'.repeat(501) },
      choices: [
        { en: 'x'.repeat(121), am: 'a' },
        { en: 'b', am: 'b' },
        { en: 'c', am: 'c' },
        { en: 'd', am: 'd' },
      ],
    });
    expect(problems(over)).toEqual({
      'text.en': 'Longer than 300 characters',
      'fact.am': 'Longer than 500 characters',
      'choices.0.en': 'Longer than 120 characters',
    });
  });

  it('counts characters as the server does (code points), not UTF-16 units', () => {
    // 120 emoji are 240 UTF-16 units but 120 code points, which the server accepts.
    const emoji120 = '😀'.repeat(120);
    const ok = valid({
      choices: [
        { en: emoji120, am: 'አ'.repeat(120) },
        { en: 'b', am: 'b' },
        { en: 'c', am: 'c' },
        { en: 'd', am: 'd' },
      ],
    });
    expect(problems(ok)).toEqual({});
    const bad = valid({
      choices: [
        { en: '😀'.repeat(121), am: 'a' },
        { en: 'b', am: 'b' },
        { en: 'c', am: 'c' },
        { en: 'd', am: 'd' },
      ],
    });
    expect(problems(bad)['choices.0.en']).toBe('Longer than 120 characters');
  });

  it('trims before checking, like the server', () => {
    const v = valid({ text: { en: `  ${'x'.repeat(300)}  `, am: '  ok  ' } });
    expect(problems(v)).toEqual({});
    expect(normalizeContent(v).text).toEqual({ en: 'x'.repeat(300), am: 'ok' });
  });

  it('rejects choices that repeat within a language, ignoring case and whitespace', () => {
    const v = valid({
      choices: [
        { en: 'Addis Ababa', am: 'አ' },
        { en: ' addis ababa ', am: 'ለ' },
        { en: 'Hawassa', am: 'ሐ' },
        { en: 'Adama', am: 'መ' },
      ],
    });
    // The later one is flagged, like the server's "choices[1] repeats another choice".
    expect(problems(v)).toEqual({ 'choices.1.en': 'Repeats another choice' });
  });

  it('checks Amharic duplicates separately from English ones', () => {
    const v = valid({
      choices: [
        { en: 'a', am: 'ሀ' },
        { en: 'b', am: 'ሀ' },
        { en: 'c', am: 'ለ' },
        { en: 'd', am: 'ሐ' },
      ],
    });
    expect(problems(v)).toEqual({ 'choices.1.am': 'Repeats another choice' });
  });

  it('does not call two blank choices duplicates (they are "Required" instead)', () => {
    const v = valid({
      choices: [
        { en: 'a', am: 'a' },
        { en: '', am: '' },
        { en: '', am: '' },
        { en: 'd', am: 'd' },
      ],
    });
    const p = problems(v);
    expect(Object.values(p)).not.toContain('Repeats another choice');
    expect(p['choices.1.en']).toBe('Required');
  });
});

describe('parseServerErrors', () => {
  it('maps the server messages onto form fields', () => {
    expect(
      parseServerErrors(
        'category is required; text.en is required; choices[2].am is longer than 120 characters; fact.am is longer than 500 characters; difficulty must be easy, medium or hard',
      ),
    ).toEqual([
      { path: 'category', message: 'Required' },
      { path: 'text.en', message: 'Required' },
      { path: 'choices.2.am', message: 'Longer than 120 characters' },
      { path: 'fact.am', message: 'Longer than 500 characters' },
      { path: 'difficulty', message: 'Must be easy, medium or hard' },
    ]);
  });

  it('marks both languages when a choice repeats, since the server does not say which', () => {
    expect(parseServerErrors('choices[1] repeats another choice')).toEqual([
      { path: 'choices.1.en', message: 'Repeats another choice' },
      { path: 'choices.1.am', message: 'Repeats another choice' },
    ]);
  });

  it('keeps unmatched messages as form-level problems', () => {
    expect(parseServerErrors('something unexpected')).toEqual([{ path: null, message: 'something unexpected' }]);
  });
});

describe('diffContent', () => {
  const base: Content = normalizeContent(toFormValues(makeQuestion()));

  it('is empty when nothing changed, even if only whitespace differs', () => {
    const same = toFormValues(makeQuestion());
    same.text.en = `  ${same.text.en}  `;
    expect(diffContent(base, same)).toEqual({});
  });

  it('returns only the changed top-level fields', () => {
    const cur = toFormValues(makeQuestion());
    cur.text.en = 'A different question?';
    cur.daily = true;
    const patch = diffContent(base, cur);
    expect(Object.keys(patch).sort()).toEqual(['daily', 'text']);
    // A changed object is sent whole, so the untouched Amharic text goes with it.
    expect(patch.text).toEqual({ en: 'A different question?', am: base.text.am });
  });

  it('sends all four choices when one changes', () => {
    const cur = toFormValues(makeQuestion());
    cur.choices[2].en = 'Mekelle';
    expect(diffContent(base, cur).choices).toHaveLength(4);
  });
});
