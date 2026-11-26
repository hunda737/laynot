import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { CATEGORIES, type CategoryId } from '@/data/questions';
import { useDesign, type CategoryTileProps } from '@/designs';
import { radius } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { Icon, type IconName } from './ui';

const ICONS = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.icon])) as Record<CategoryId, string>;

/**
 * A category tile. `sm` is an icon-only block of the category's colour (decoration), the same in
 * every design. The larger sizes (`md` in a sideways scroller, `grid` in a grid cell) are drawn by
 * the current design.
 */
export function CategoryTile({ size = 'md', ...props }: Omit<CategoryTileProps, 'size'> & { size?: 'sm' | 'md' | 'grid' }) {
  const { CategoryTile: DesignTile } = useDesign();
  const { cat, scheme, colors } = useTheme();

  if (size === 'sm') {
    const edge = scheme === 'dark' && { borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' };
    return (
      <View style={[styles.small, { backgroundColor: cat[props.id].solid }, edge, props.style as StyleProp<ViewStyle>]}>
        <Icon name={ICONS[props.id] as IconName} size={26} color={colors.onAccent} />
      </View>
    );
  }
  return <DesignTile size={size} {...props} />;
}

const styles = StyleSheet.create({
  small: { width: 64, height: 64, borderRadius: radius.md + 4, alignItems: 'center', justifyContent: 'center' },
});
