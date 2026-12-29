import { blitzRun } from '@/data/games/blitz';
import { CATEGORIES, QUESTION_BY_ID } from '@/data/questions';
import { tints } from '@/theme/tokens';
import { BUILT_IN, CATEGORY_COLORS, CATEGORY_ICONS, closedIds, DEFAULT_COLOR, DEFAULT_ICON, findCategory, parseCategories } from '../categories';
import { flashDeck } from '../flash';
import { seeded } from '../rng';

/** A category as the server sends it. */
const sent = (id: string, more: object = {}) => ({
  id, sortOrder: 0, icon: 'rocket', color: 'orange', name: { en: `${id} en`, am: `${id} am` }, hidden: false, servable: 40, playable: true, ...more,
});

describe('built-in categories', () => {
  it('keep their order, names, icons and colours', () => {
    expect(BUILT_IN.map((c) => c.id)).toEqual(CATEGORIES.map((c) => c.id));
    for (const [i, c] of BUILT_IN.entries()) {
      // The fallback would hide a name missing from the lists the portal offers.
      expect(c.icon).toBe(CATEGORIES[i].icon);
      expect(c.color).toBe(CATEGORIES[i].color);
      expect(c.name.en).toBeTruthy();
      expect(c.name.am).toBeTruthy();
      expect(c.questions).toBeGreaterThan(0);
      expect(c.hidden).toBe(false);
    }
  });

  it('has shades for every colour, in both themes', () => {
    expect(new Set(CATEGORY_ICONS).size).toBe(CATEGORY_ICONS.length);
    for (const scheme of ['light', 'dark'] as const) expect(Object.keys(tints[scheme])).toEqual([...CATEGORY_COLORS]);
  });
});

describe("the server's list", () => {
  it('is used in its order, with its names, icons and colours', () => {
    const list = parseCategories({ categories: [sent('space'), sent('science', { icon: 'planet', hidden: true })] })!;
    expect(list.map((c) => c.id)).toEqual(['space', 'science']);
    expect(list[0]).toEqual({ id: 'space', name: { en: 'space en', am: 'space am' }, icon: 'rocket', color: 'orange', hidden: false, questions: 40, playable: true });
    expect(findCategory(list, 'science')).toMatchObject({ name: { en: 'science en' }, icon: 'planet', hidden: true });
  });

  it('survives an icon, colour or field this app does not know', () => {
    const list = parseCategories({ categories: [sent('a', { icon: 'from-the-future', color: 'mauve', servable: undefined, playable: undefined }), { id: 5 }, null] })!;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ icon: DEFAULT_ICON, color: DEFAULT_COLOR, questions: 0, playable: false });
  });

  it('is ignored when it is not a list of categories', () => {
    for (const odd of [null, undefined, 'x', {}, { categories: null }, { categories: [] }, { categories: [{}] }]) expect(parseCategories(odd)).toBeNull();
  });

  it('never leaves an id without a look', () => {
    expect(findCategory([], 'football')).toEqual(BUILT_IN.find((c) => c.id === 'football'));
    expect(findCategory([], 'brandnew')).toMatchObject({ id: 'brandnew', name: { en: 'General' }, icon: DEFAULT_ICON, color: DEFAULT_COLOR });
  });
});

describe('games made on the phone', () => {
  it('leave out hidden categories', () => {
    expect(closedIds(BUILT_IN)).toEqual([]);
    const closed = closedIds(BUILT_IN.map((c) => ({ ...c, hidden: c.id === 'football' })));
    expect(closed).toEqual(['football']);

    for (let i = 0; i < 20; i++) {
      for (const s of blitzRun(`k${i}`, 30, closed)) {
        const q = QUESTION_BY_ID[s.id.replace(/^tf-/, '').replace(/-[tf]$/, '')];
        expect(q?.category).not.toBe('football');
      }
      expect(flashDeck('mixed', seeded(`f${i}`), closed).map((c) => c.topic)).not.toContain('football');
    }
    // Nothing hidden: the daily run stays the same for everyone.
    expect(blitzRun('blitz:2026-11-01', 20, [])).toEqual(blitzRun('blitz:2026-11-01', 20));
  });
});
