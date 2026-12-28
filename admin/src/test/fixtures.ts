import type { Category, Question, QuestionDetail } from '@/api/types';

export const CATEGORIES: Category[] = [
  { id: 'gen', sortOrder: 1, icon: '🌍', name: { en: 'General', am: 'አጠቃላይ' }, servable: 60, playable: true },
  { id: 'bks', sortOrder: 2, icon: '📚', name: { en: 'Books', am: 'መጻሕፍት' }, servable: 12, playable: false },
];

export function makeQuestion(over: Partial<Question> = {}): Question {
  return {
    id: 'gen-1',
    category: 'gen',
    difficulty: 'easy',
    text: { en: 'What is the capital of Ethiopia?', am: 'የኢትዮጵያ ዋና ከተማ ማን ናት?' },
    choices: [
      { en: 'Addis Ababa', am: 'አዲስ አበባ' },
      { en: 'Gondar', am: 'ጎንደር' },
      { en: 'Hawassa', am: 'ሀዋሳ' },
      { en: 'Adama', am: 'አዳማ' },
    ],
    fact: { en: 'Addis Ababa means "new flower".', am: 'አዲስ አበባ ማለት አዲስ አበባ ማለት ነው።' },
    picture: '',
    daily: false,
    status: 'draft',
    ord: 0,
    version: 3,
    createdBy: 7,
    updatedBy: 7,
    reviewedBy: null,
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
    publishedAt: null,
    tags: [],
    groupId: null,
    expiresAt: null,
    levelLocked: false,
    measuredLevel: null,
    lastDailyDay: null,
    ...over,
  };
}

export function makeDetail(over: Partial<QuestionDetail> = {}): QuestionDetail {
  return { ...makeQuestion(), revisions: [], reports: [], stats: null, ...over };
}
