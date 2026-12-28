import { COUNTRIES, FLAG_CHOICES, LOOK_ALIKES } from '@/data/bank/flags';
import { FLAG_IMAGES } from '@/data/flagImages';
import { FLAG_KEYS } from '@/data/flagKeys';
import { blitzRun } from '@/data/games/blitz';
import { QUESTIONS } from '@/data/questions';
import { playable } from '@/lib/live';
import { itemToPlayable } from '@/lib/liveDaily';

const flags = QUESTIONS.filter((q) => q.category === 'flags');

describe('flag questions', () => {
  it('each shows the flag of its right answer, and every picture is bundled', () => {
    for (const q of flags) {
      const [code] = FLAG_CHOICES[q.id];
      expect(q.picture).toBe(FLAG_KEYS[code as keyof typeof FLAG_KEYS]);
      expect(q.choices[0].en).toBe(COUNTRIES[code][0]);
      expect(FLAG_IMAGES[q.picture!]).toBeDefined();
    }
    expect(new Set(flags.map((q) => q.picture)).size).toBe(flags.length);
  });

  it('never offers a look-alike flag as a wrong answer', () => {
    for (const [id, [answer, ...wrong]] of Object.entries(FLAG_CHOICES)) {
      for (const group of LOOK_ALIKES.filter((g) => g.includes(answer))) {
        expect([id, wrong.filter((c) => group.includes(c))]).toEqual([id, []]);
      }
    }
  });

  it('names no country in the picture key', () => {
    for (const q of flags) expect(q.picture).toMatch(/^[0-9a-f]{32}$/);
  });

  it('stays out of True or False, which would show it without its flag', () => {
    for (let run = 0; run < 40; run++) {
      expect(blitzRun(`check-${run}`, 30).filter((s) => s.id.includes('flag-'))).toEqual([]);
    }
  });

  it('keeps its picture when a server sends it', () => {
    const q = flags[0];
    const item = { questionId: q.id, level: 'easy' as const, text: q.text, choices: q.choices, picture: q.picture };
    expect(itemToPlayable(item, 'flags').question.picture).toBe(q.picture);
    expect(playable({ ...q, order: [0, 1, 2, 3] })?.question.picture).toBe(q.picture);
  });
});
