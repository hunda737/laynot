import { ICON_PATHS } from './icons';

/** What a category can look like. The server and the app (app/src/lib/categories.ts, theme/tokens.ts) have the same lists. */
export type IconName = keyof typeof ICON_PATHS;
export const ICONS = Object.keys(ICON_PATHS) as IconName[];

/** The tile colour of each, as in the app. All carry white text. */
export const COLORS: Record<string, string> = {
  amber: '#925B06',
  orange: '#C2410C',
  red: '#B91C1C',
  pink: '#BE185D',
  purple: '#7E22CE',
  indigo: '#4338CA',
  blue: '#1D4ED8',
  cyan: '#0E7490',
  teal: '#0F766E',
  green: '#15803D',
  lime: '#4D7C0F',
  slate: '#475569',
};

/** "musical-notes" as people read it: "musical notes". */
export const iconLabel = (name: string) => name.replaceAll('-', ' ');
