import type { DailyAnswerResult, ServedQuestion } from '@/services/api/contracts';
import { recordFrom } from '@/store/useLiveDailyStore';
import { forReview, revealed, toBoardEntries, toLog, toPlayable } from '../liveDaily';

// The live Daily store reaches the saved settings, which need the phone's storage.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const served: ServedQuestion = {
  idx: 2,
  total: 10,
  questionId: 'q1',
  category: 'ethiopia',
  difficulty: 'medium',
  text: { en: 'Capital?', am: 'ዋና ከተማ?' },
  choices: [
    { en: 'Hawassa', am: 'ሀዋሳ' },
    { en: 'Addis Ababa', am: 'አዲስ አበባ' },
    { en: 'Bahir Dar', am: 'ባህር ዳር' },
    { en: 'Mekelle', am: 'መቀሌ' },
  ],
  servedAt: '2026-12-05T08:00:00Z',
  timeLimitMs: 20000,
  remainingMs: 20000,
};

const answer = (over: Partial<DailyAnswerResult> = {}): DailyAnswerResult => ({
  idx: 2,
  mark: 'wrong',
  pick: 0,
  correctPick: 1,
  points: 0,
  elapsedMs: 4000,
  fact: { en: 'Addis Ababa is the capital.', am: 'አዲስ አበባ ዋና ከተማ ናት።' },
  score: 30,
  correct: 1,
  finished: false,
  summary: null,
  ...over,
});

describe('served question -> play screen', () => {
  it('shows the choices in the order the server sent them, with no right answer yet', () => {
    const pq = toPlayable(served);
    expect(pq.order).toEqual([0, 1, 2, 3]);
    expect(pq.question.choices[1].en).toBe('Addis Ababa');
    expect(pq.correct).toBeUndefined();
  });

  it('learns the right choice and the fact from the answer', () => {
    const pq = revealed(toPlayable(served), answer());
    expect(pq.correct).toBe(1);
    expect(pq.question.fact.en).toContain('capital');
    expect(pq.order).toEqual([0, 1, 2, 3]);
  });

  it('logs the answer by served position', () => {
    expect(toLog(toPlayable(served), answer({ pick: 3, mark: 'wrong' }))).toEqual({ questionId: 'q1', pick: 3, mark: 'wrong', points: 0 });
    expect(toLog(toPlayable(served), answer({ pick: null, mark: 'timeout' })).pick).toBeNull();
  });
});

describe('forReview: right answer first', () => {
  it('moves the right choice to index 0 and keeps the others in order', () => {
    const { question } = forReview(toPlayable(served), answer());
    expect(question.choices.map((c) => c.en)).toEqual(['Addis Ababa', 'Hawassa', 'Bahir Dar', 'Mekelle']);
  });

  it('moves the player pick with its choice', () => {
    expect(forReview(toPlayable(served), answer({ pick: 0 })).pick).toBe(1); // Hawassa is now second
    expect(forReview(toPlayable(served), answer({ pick: 3 })).pick).toBe(3); // Mekelle stays last
    expect(forReview(toPlayable(served), answer({ pick: 1, mark: 'correct' })).pick).toBe(0); // the right one
    expect(forReview(toPlayable(served), answer({ pick: null, mark: 'timeout' })).pick).toBeNull();
  });
});

describe('toBoardEntries', () => {
  const top = [
    { rank: 1, name: 'Sara', score: 900, correct: 9, totalMs: 1 },
    { rank: 2, name: 'Me', score: 800, correct: 8, totalMs: 1, me: true },
  ];

  it('marks your row and uses your own name', () => {
    const e = toBoardEntries(top, top[1], 'You');
    expect(e.map((x) => [x.rank, x.name, x.isYou])).toEqual([
      [1, 'Sara', false],
      [2, 'You', true],
    ]);
  });

  it('adds you below the top list with your real rank', () => {
    const e = toBoardEntries([top[0]], { rank: 87, name: 'Me', score: 120, correct: 1, totalMs: 1, daysPlayed: 3 }, 'You');
    expect(e).toHaveLength(2);
    expect(e[1]).toMatchObject({ rank: 87, isYou: true, daysPlayed: 3 });
  });

  it('has no you row when you have not played', () => {
    expect(toBoardEntries([top[0]], null, 'You').some((x) => x.isYou)).toBe(false);
  });
});

it("takes the streak for the result from the server's answer", () => {
  const streak = { current: 3, best: 5, lastDay: '2027-01-01', days: ['2027-01-01'] };
  const summary = { day: '2027-01-01', score: 10, correct: 1, total: 10, answers: [], streak };
  expect(recordFrom(summary, []).streakAfter).toBe(3);
  expect(recordFrom({ ...summary, streak: undefined }, []).streakAfter).toBe(0);
});
