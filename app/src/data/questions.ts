import { BOOKS } from './bank/books';
import { CAPITALS } from './bank/capitals';
import { ENTERTAINMENT } from './bank/entertainment';
import { ETHIOPIA } from './bank/ethiopia';
import { FLAGS } from './bank/flags';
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
];

/** The Daily Challenge pool: questions with broad appeal. */
export const DAILY_POOL: Question[] = QUESTIONS.filter((x) => x.daily);

export const QUESTION_BY_ID: Record<string, Question> = Object.fromEntries(QUESTIONS.map((x) => [x.id, x]));

// Append new categories at the end. Duel share codes store a category as its index in this list.
export const CATEGORIES: { id: CategoryId; icon: string }[] = [
  { id: 'ethiopia', icon: 'flag' },
  { id: 'geography', icon: 'earth' },
  { id: 'football', icon: 'football' },
  { id: 'science', icon: 'flask' },
  { id: 'movies', icon: 'film' },
  { id: 'entertainment', icon: 'musical-notes' },
  { id: 'general', icon: 'bulb' },
  { id: 'books', icon: 'book' },
  { id: 'flags', icon: 'earth' },
  { id: 'capitals', icon: 'business' },
];
