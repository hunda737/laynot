import type { IoniconsIconName } from '@react-native-vector-icons/ionicons';

import { CATEGORIES, QUESTIONS, type CategoryId } from '@/data/questions';
import type { Localized } from '@/i18n';
import { am } from '@/i18n/am';
import { en } from '@/i18n/en';

/** Every icon the portal offers for a category. Keep the same list as `Icons` in backend/internal/question/category.go. */
export const CATEGORY_ICONS = [
  'flag', 'earth', 'football', 'flask', 'film', 'musical-notes', 'bulb', 'book', 'business', 'star', 'trophy', 'heart',
  'restaurant', 'car', 'airplane', 'paw', 'leaf', 'planet', 'calculator', 'color-palette', 'game-controller',
  'phone-portrait', 'hardware-chip', 'people', 'person', 'cash', 'cart', 'shirt', 'medkit', 'school', 'newspaper', 'time',
  'language', 'camera', 'tv', 'mic', 'fitness', 'basketball', 'bicycle', 'sunny', 'library', 'rocket', 'cafe', 'home',
  'hammer', 'globe',
] as const satisfies readonly IoniconsIconName[];

/** Every colour the portal offers. Keep the same list as `Colors` in category.go. The shades are in theme/tokens. */
export const CATEGORY_COLORS = [
  'amber', 'orange', 'red', 'pink', 'purple', 'indigo', 'blue', 'cyan', 'teal', 'green', 'lime', 'slate',
] as const;

export type CategoryIcon = (typeof CATEGORY_ICONS)[number];
export type CategoryColorName = (typeof CATEGORY_COLORS)[number];

/** What a category looks like when nothing better is known, for example one added after this phone last asked. */
export const DEFAULT_ICON: CategoryIcon = 'bulb';
export const DEFAULT_COLOR: CategoryColorName = 'slate';

export interface Category {
  id: string;
  name: Localized;
  icon: CategoryIcon;
  color: CategoryColorName;
  /** In no new game. Kept only so old results still have a name. */
  hidden: boolean;
  /** How many questions it has to play. */
  questions: number;
  /** Has enough questions for Topic Play. */
  playable: boolean;
}

const iconOf = (v: unknown): CategoryIcon => CATEGORY_ICONS.find((i) => i === v) ?? DEFAULT_ICON;
const colorOf = (v: unknown): CategoryColorName => CATEGORY_COLORS.find((c) => c === v) ?? DEFAULT_COLOR;

const nameOf = (id: CategoryId): Localized => ({ en: en[`cat.${id}`], am: am[`cat.${id}`] });

/** The list the app was built with: all of Demo, and Live until the server has answered once. */
export const BUILT_IN: readonly Category[] = CATEGORIES.map((c) => ({
  id: c.id,
  name: nameOf(c.id),
  icon: iconOf(c.icon),
  color: colorOf(c.color),
  hidden: false,
  questions: QUESTIONS.filter((q) => q.category === c.id).length,
  playable: true,
}));

/** Reads the server's answer, in its order. Null when it isn't a list of categories, so the last good one is kept. */
export function parseCategories(answer: unknown): Category[] | null {
  const list = (answer as { categories?: unknown } | null)?.categories;
  if (!Array.isArray(list)) return null;
  const out: Category[] = [];
  for (const c of list as Record<string, unknown>[]) {
    const name = c?.name as Partial<Localized> | undefined;
    if (typeof c?.id !== 'string' || !c.id || !name?.en) continue;
    out.push({
      id: c.id,
      name: { en: name.en, am: name.am || name.en },
      icon: iconOf(c.icon),
      color: colorOf(c.color),
      hidden: c.hidden === true,
      questions: typeof c.servable === 'number' ? c.servable : 0,
      playable: c.playable === true,
    });
  }
  return out.length > 0 ? out : null;
}

/** One category by id: from `list`, else as built in, else a safe default, so an unknown id never breaks a screen. */
export function findCategory(list: readonly Category[], id: string): Category {
  return (
    list.find((c) => c.id === id) ??
    BUILT_IN.find((c) => c.id === id) ?? { id, name: nameOf('general'), icon: DEFAULT_ICON, color: DEFAULT_COLOR, hidden: false, questions: 0, playable: false }
  );
}

/** The built-in categories a player may not get new questions from, for games that use the built-in bank. */
export function closedIds(list: readonly Category[]): string[] {
  return BUILT_IN.filter((b) => !list.some((c) => c.id === b.id && !c.hidden)).map((b) => b.id);
}
