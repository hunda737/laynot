import type { CategoryId, Difficulty, Question } from '@/data/bank/builder';
import type { AnswerLog } from '@/store/useGameStore';
import type { DailyAnswerResult, LocalizedText, RoundItem, ServedQuestion, ServerBoardRow } from '@/services/api/contracts';
import type { BoardEntry } from './leaderboard';
import type { PlayableQuestion } from './daily';

/**
 * The server serves a question with the choices already in this player's order and does not say
 * which is right. The play screen's own shape wants "choice 0 is right, plus an order", so for a
 * served question we show the choices as they came (`order` is the identity) and add `correct`
 * once the answer is in.
 */
export function toPlayable(q: ServedQuestion): PlayableQuestion {
  return {
    question: {
      id: q.questionId,
      category: q.category as CategoryId,
      difficulty: q.difficulty as Difficulty,
      text: q.text,
      choices: q.choices,
      picture: q.picture,
      fact: { en: '', am: '' },
    },
    order: [0, 1, 2, 3],
  };
}

/** The same question once answered: knows the right choice and carries the fact. */
export function revealed(pq: PlayableQuestion, r: { fact: LocalizedText; correctPick: number | null }): PlayableQuestion {
  return { ...pq, question: { ...pq.question, fact: r.fact }, ...(r.correctPick === null ? {} : { correct: r.correctPick }) };
}

/** A Topic Play round item, shown the same way as a served Daily question. */
export function itemToPlayable(item: RoundItem, category: string): PlayableQuestion {
  return toPlayable({ questionId: item.questionId, category, difficulty: item.level, text: item.text, choices: item.choices, picture: item.picture } as ServedQuestion);
}

/** What the play screen records for an answer. `pick` stays the served position, as `QuestionView` expects. */
export function toLog(pq: PlayableQuestion, r: DailyAnswerResult): AnswerLog {
  return { questionId: pq.question.id, pick: r.pick, mark: r.mark, points: r.points };
}

/**
 * A question in the app's stored shape (right answer first) with the player's pick moved to
 * match, for the result screen's review list.
 */
export function forReview(pq: PlayableQuestion, r: DailyAnswerResult): { question: Question; pick: number | null } {
  const served = pq.question.choices;
  const rest = served.map((_, i) => i).filter((i) => i !== r.correctPick);
  const order = [r.correctPick, ...rest];
  const choices = order.map((i) => served[i]) as Question['choices'];
  return {
    question: { ...pq.question, fact: r.fact, choices },
    pick: r.pick === null ? null : order.indexOf(r.pick),
  };
}

/**
 * A server board as the ranks screen draws it. Your own row is marked and, if you are below the
 * top list, added at the bottom with your real rank.
 */
export function toBoardEntries(top: ServerBoardRow[], me: ServerBoardRow | null, youName: string): BoardEntry[] {
  const row = (r: ServerBoardRow, isYou: boolean): BoardEntry => ({
    id: isYou ? 'you' : `${r.rank}:${r.name}`,
    name: isYou ? youName : r.name,
    city: '',
    score: r.score,
    daysPlayed: r.daysPlayed ?? 1,
    rank: r.rank,
    isYou,
  });
  const entries = top.map((r) => row(r, !!r.me));
  if (me && !entries.some((e) => e.isYou)) entries.push(row(me, true));
  return entries;
}
