import { useGame } from '@/store/useGameStore';
import { CategoryTile as ClassicCategoryTile } from './classic/CategoryTile';
import { GamesPreview as ClassicGamesPreview } from './classic/GamesPreview';
import { ClassicHome } from './classic/Home';
import { CategoryTile as SketchCategoryTile } from './sketch/CategoryTile';
import { GamesPreview as SketchGamesPreview } from './sketch/GamesPreview';
import { SketchHome } from './sketch/Home';
import type { Design, DesignId } from './types';

export type { CategoryTileProps, Design, DesignId } from './types';

export const DESIGNS: Record<DesignId, Design> = {
  sketch: {
    id: 'sketch',
    label: 'settings.designSketch',
    Home: SketchHome,
    CategoryTile: SketchCategoryTile,
    GamesPreview: SketchGamesPreview,
  },
  classic: {
    id: 'classic',
    label: 'settings.designClassic',
    Home: ClassicHome,
    CategoryTile: ClassicCategoryTile,
    GamesPreview: ClassicGamesPreview,
  },
};

/** The order designs appear in Settings. */
export const DESIGN_ORDER: DesignId[] = ['classic', 'sketch'];

export const DEFAULT_DESIGN: DesignId = 'classic';

/** The design the player picked. An id that no longer exists (a removed design) falls back to the default. */
export function useDesign(): Design {
  const pref = useGame((s) => s.designPref);
  return DESIGNS[pref] ?? DESIGNS[DEFAULT_DESIGN];
}
