import type { ComponentType, ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { CategoryId } from '@/data/questions';
import type { StringKey } from '@/i18n';
import type { DayGames } from '@/lib/games/common';

/** Every design the player can pick. Add an id here, then register it in `designs/index.ts`. */
export type DesignId = 'sketch' | 'classic';

export interface CategoryTileProps {
  id: CategoryId;
  size?: 'md' | 'grid';
  caption?: string;
  /** Shown in the top-right corner, e.g. a "Sponsored" badge. */
  badge?: ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * A design is the set of components that replace whole pieces of UI. Colours and light/dark
 * stay in the theme (`useTheme`), so every design works in both.
 */
export interface Design {
  id: DesignId;
  /** Name shown in Settings. */
  label: StringKey;
  /** The whole Home tab body. */
  Home: ComponentType;
  /** A category tile in a scroller or grid. The small decorative tile is the same in every design. */
  CategoryTile: ComponentType<CategoryTileProps>;
  /** The Games row on Home. */
  GamesPreview: ComponentType<{ today: DayGames | undefined }>;
}
