import type { Content, Localized } from '@/api/types';

export interface FieldChange {
  label: string;
  before: string;
  after: string;
  /** Set for Amharic values so they render with the Ethiopic font. */
  lang?: 'en' | 'am';
  /** before and after are picture keys. */
  picture?: boolean;
}

function localized(changes: FieldChange[], label: string, a: Localized, b: Localized) {
  if (a.en !== b.en) changes.push({ label: `${label} (English)`, before: a.en, after: b.en, lang: 'en' });
  if (a.am !== b.am) changes.push({ label: `${label} (Amharic)`, before: a.am, after: b.am, lang: 'am' });
}

/** Field-by-field differences between two snapshots. Empty when only the status moved. */
export function diffSnapshots(prev: Content, next: Content): FieldChange[] {
  const out: FieldChange[] = [];
  if (prev.category !== next.category) out.push({ label: 'Category', before: prev.category, after: next.category });
  if (prev.difficulty !== next.difficulty) out.push({ label: 'Difficulty', before: prev.difficulty, after: next.difficulty });
  if (prev.daily !== next.daily) {
    out.push({ label: 'Daily Challenge pool', before: prev.daily ? 'In the pool' : 'Not in the pool', after: next.daily ? 'In the pool' : 'Not in the pool' });
  }
  localized(out, 'Question text', prev.text, next.text);
  next.choices.forEach((choice, i) => {
    const before = prev.choices[i] ?? { en: '', am: '' };
    localized(out, i === 0 ? 'Correct answer' : `Wrong answer ${i}`, before, choice);
  });
  localized(out, 'Fact', prev.fact, next.fact);
  // Snapshots from before questions had pictures have none.
  const [before, after] = [prev.picture ?? '', next.picture ?? ''];
  if (before !== after) out.push({ label: 'Picture', before, after, picture: true });
  return out;
}
