import { BOOKS } from './bank/books';
import { CAPITALS } from './bank/capitals';
import { ENTERTAINMENT } from './bank/entertainment';
import { ETHIOPIA } from './bank/ethiopia';
import { FLAGS, MORE_FLAGS } from './bank/flags';
import { FOOTBALL } from './bank/football';
import { GENERAL } from './bank/general';
import { GEOGRAPHY } from './bank/geography';
import { MOVIES } from './bank/movies';
import { SCIENCE } from './bank/science';
import type { CategoryId, Question } from './bank/builder';

export { DIFFICULTIES } from './bank/builder';
export type { CategoryId, Difficulty, Question } from './bank/builder';

// Facts are written from general knowledge for the demo. Check them before showing to a client.
// Levels are a first guess; the real app should re-tag them from players' answer rates.
// One file per category lives in ./bank, about 100 questions each (Geography has fewer since its
// capital-city questions moved to their own category).
export const QUESTIONS: Question[] = [
  ...ETHIOPIA,
  ...GEOGRAPHY,
  ...FOOTBALL,
  ...SCIENCE,
  ...ENTERTAINMENT, // Music (id kept as 'entertainment' so saved progress still matches)
  ...MOVIES,
  ...GENERAL,
  ...BOOKS,
  ...FLAGS,
  ...CAPITALS,
  // New questions go at the end: duel codes already shared point at positions in this list.
  ...MORE_FLAGS,
];

/** The Daily Challenge pool: questions with broad appeal. */
export const DAILY_POOL: Question[] = QUESTIONS.filter((x) => x.daily);

export const QUESTION_BY_ID: Record<string, Question> = Object.fromEntries(QUESTIONS.map((x) => [x.id, x]));

/**
 * The built-in list, in the order it is shown. Demo uses it as it is; Live mode takes the list from the server
 * (store/useCategoriesStore) and falls back to this one. The order is free: duel codes have their own (lib/duel).
 */
export const CATEGORIES: { id: CategoryId; icon: string; color: string }[] = [
  { id: 'ethiopia', icon: 'flag', color: 'amber' },
  { id: 'geography', icon: 'earth', color: 'blue' },
  { id: 'football', icon: 'football', color: 'green' },
  { id: 'science', icon: 'flask', color: 'cyan' },
  { id: 'movies', icon: 'film', color: 'purple' },
  { id: 'entertainment', icon: 'musical-notes', color: 'pink' },
  { id: 'general', icon: 'bulb', color: 'slate' },
  { id: 'books', icon: 'book', color: 'teal' },
  { id: 'flags', icon: 'earth', color: 'red' },
  { id: 'capitals', icon: 'business', color: 'lime' },
];
