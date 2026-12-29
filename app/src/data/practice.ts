import type { PlayableQuestion } from '@/lib/daily';

/**
 * The question to try while waiting for a live game. It is only here, never in the question bank or on the
 * server, so it can't be scored and can't give away a question of the game.
 */
export const PRACTICE: PlayableQuestion = {
  question: {
    id: 'practice',
    category: 'general',
    difficulty: 'easy',
    text: { en: 'Which of these animals can fly?', am: 'ከእነዚህ እንስሳት መካከል መብረር የሚችለው የትኛው ነው?' },
    choices: [
      { en: 'Eagle', am: 'ንስር' },
      { en: 'Lion', am: 'አንበሳ' },
      { en: 'Donkey', am: 'አህያ' },
      { en: 'Elephant', am: 'ዝሆን' },
    ],
    fact: {
      en: 'In the game, a faster right answer earns more points.',
      am: 'በጨዋታው ውስጥ ትክክለኛ መልስ በፍጥነት ሲሰጥ ብዙ ነጥብ ያስገኛል።',
    },
  },
  order: [2, 0, 3, 1],
};
