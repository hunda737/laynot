// Exports the app's question bank for the Go backend, in bank order:
//   backend/seed/questions.json              categories + questions (the seed file)
//   backend/internal/question/testdata/daily_golden.json
//                                            the app's own Daily Challenge picks for a few days,
//                                            so the Go port can be checked against them
//
// Run from the repo root:
//   node --import ./server/src/register.js app/scripts/export-questions.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATEGORIES, QUESTIONS } from '../src/data/questions.ts';
import { dailyQuestions } from '../src/lib/daily.ts';
import { en } from '../src/i18n/en.ts';
import { am } from '../src/i18n/am.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function write(rel, data) {
  const file = path.join(ROOT, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(`wrote ${rel}`);
}

const seed = {
  categories: CATEGORIES.map((c, i) => ({
    id: c.id,
    icon: c.icon,
    sortOrder: i,
    name: { en: en[`cat.${c.id}`], am: am[`cat.${c.id}`] },
  })),
  questions: QUESTIONS.map((q) => ({
    id: q.id,
    category: q.category,
    difficulty: q.difficulty,
    text: q.text,
    choices: q.choices,
    fact: q.fact,
    daily: Boolean(q.daily),
  })),
};
write('backend/seed/questions.json', seed);

const days = ['2026-11-01', '2026-11-26', '2026-12-31', '2027-02-14', '2027-06-30'];
write(
  'backend/internal/question/testdata/daily_golden.json',
  days.map((day) => ({
    day,
    items: dailyQuestions(day).map((pq) => ({ id: pq.question.id, order: pq.order })),
  })),
);
console.log(`${seed.categories.length} categories, ${seed.questions.length} questions`);
