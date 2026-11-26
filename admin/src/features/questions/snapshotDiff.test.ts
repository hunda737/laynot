import { describe, expect, it } from 'vitest';
import { makeQuestion } from '@/test/fixtures';
import { toFormValues, normalizeContent } from './questionSchema';
import { diffSnapshots } from './snapshotDiff';

const base = () => normalizeContent(toFormValues(makeQuestion()));

describe('diffSnapshots', () => {
  it('is empty when only the status moved', () => {
    expect(diffSnapshots(base(), base())).toEqual([]);
  });

  it('lists each changed field with its language', () => {
    const next = base();
    next.text.am = 'አዲስ ጽሑፍ';
    next.choices[2].en = 'Mekelle';
    next.difficulty = 'hard';
    next.daily = true;
    const labels = diffSnapshots(base(), next).map((c) => c.label);
    expect(labels).toEqual(['Difficulty', 'Daily Challenge pool', 'Question text (Amharic)', 'Wrong answer 2 (English)']);
  });

  it('marks Amharic values so they render with the Ethiopic font', () => {
    const next = base();
    next.fact.am = 'አዲስ እውነታ';
    const [change] = diffSnapshots(base(), next);
    expect(change).toMatchObject({ label: 'Fact (Amharic)', lang: 'am', after: 'አዲስ እውነታ' });
  });

  it('calls the first choice the correct answer', () => {
    const next = base();
    next.choices[0].en = 'Addis';
    expect(diffSnapshots(base(), next)[0].label).toBe('Correct answer (English)');
  });
});
