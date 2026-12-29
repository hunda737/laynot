import { useCallback, useMemo } from 'react';

import { useT } from '@/i18n';
import { BUILT_IN, findCategory, type Category, type CategoryIcon } from '@/lib/categories';
import { useWantsLive } from '@/services/api';
import { useCategoriesStore } from '@/store/useCategoriesStore';
import { modeColors, type CategoryColor } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** Every known category, hidden ones too. Live: the server's list. Demo: the built-in one. */
export function useAllCategories(): readonly Category[] {
  const live = useWantsLive();
  const list = useCategoriesStore((s) => s.list);
  return live && list ? list : BUILT_IN;
}

/** The categories to offer for a new game, in the order to show them. */
export function useCategories(): readonly Category[] {
  const all = useAllCategories();
  return useMemo(() => all.filter((c) => !c.hidden), [all]);
}

export interface CategoryLook extends CategoryColor {
  /** In the player's language. */
  name: string;
  icon: CategoryIcon | 'shuffle';
}

/** How to show a category, by id. Any id works, hidden and unknown ones included, and so does "mixed". */
export function useCategoryLook(): (id: string) => CategoryLook {
  const all = useAllCategories();
  const { colors, tints } = useTheme();
  const { t, L } = useT();
  return useCallback(
    (id) => {
      if (id === 'mixed') return { name: t('level.mixed'), icon: 'shuffle', solid: modeColors.duel, soft: colors.surfaceAlt, fg: colors.textMuted };
      const c = findCategory(all, id);
      return { name: L(c.name), icon: c.icon, ...tints[c.color] };
    },
    [all, colors, tints, t, L],
  );
}
