import { useColorScheme } from 'react-native';

import type { CategoryColorName } from '@/lib/categories';
import { useTelegramScheme } from '@/services/telegram';
import { useGame } from '@/store/useGameStore';
import { dark, light, shadow, tints, type CategoryColor, type Palette, type Shadows } from './tokens';

export interface Theme {
  colors: Palette;
  scheme: 'light' | 'dark';
  shadow: Shadows;
  /** Accents by colour name. For a category's own, use `useCategoryLook`. */
  tints: Record<CategoryColorName, CategoryColor>;
}

export function useTheme(): Theme {
  const device = useColorScheme();
  // Inside Telegram, "system" means Telegram's own light or dark mode.
  const telegram = useTelegramScheme();
  const system = telegram ?? device;
  const pref = useGame((s) => s.themePref);
  const scheme = pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref;
  return {
    colors: scheme === 'dark' ? dark : light,
    scheme,
    shadow: shadow[scheme],
    tints: tints[scheme],
  };
}
