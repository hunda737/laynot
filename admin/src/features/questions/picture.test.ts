import { describe, expect, it } from 'vitest';
import { makeQuestion } from '@/test/fixtures';
import { diffContent, normalizeContent, parseServerErrors, questionSchema, toFormValues } from './questionSchema';
import { diffSnapshots } from './snapshotDiff';

const key = '0123456789abcdef0123456789abcdef';

describe('question pictures', () => {
  it('a flag question needs one', () => {
    const values = { ...toFormValues(makeQuestion()), category: 'flags' };
    expect(questionSchema.safeParse(values).error?.issues.map((i) => i.path.join('.'))).toContain('picture');
    expect(questionSchema.safeParse({ ...values, picture: key }).success).toBe(true);
  });

  it('is saved only when it changes, and taking it away is a change', () => {
    const q = makeQuestion({ picture: key });
    expect(diffContent(q, toFormValues(q))).toEqual({});
    expect(diffContent(q, { ...toFormValues(q), picture: '' })).toEqual({ picture: '' });
  });

  it('shows in the history, and old snapshots without one are no change', () => {
    const before = normalizeContent(makeQuestion());
    expect(diffSnapshots(before, { ...before, picture: key })).toEqual([{ label: 'Picture', before: '', after: key, picture: true }]);
    const old = { ...before, picture: undefined as unknown as string };
    expect(diffSnapshots(old, before)).toEqual([]);
  });

  it('puts the server’s complaint on the field', () => {
    expect(parseServerErrors('picture is required for a flag question')).toEqual([{ path: 'picture', message: 'Required for a flag question' }]);
  });
});
