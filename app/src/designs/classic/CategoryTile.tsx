import { StyleSheet, View } from 'react-native';

import { PressableScale } from '@/components/motion';
import { Icon, Txt } from '@/components/ui';
import { useCategoryLook } from '@/hooks/useCategories';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import type { CategoryTileProps } from '../types';

/** A category as a block of its own colour: `md` is the fixed-size tile in a sideways scroller, `grid` fills a grid cell. */
export function CategoryTile({ id, size = 'md', caption, badge, onPress, style }: CategoryTileProps) {
  const { scheme, colors } = useTheme();
  const { name, icon, solid } = useCategoryLook()(id);
  const edge = scheme === 'dark' && { borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' };

  const body = (
    <>
      <View style={[styles.blob, { pointerEvents: 'none' }]} />
      <View style={styles.top}>
        <View style={styles.iconChip}>
          <Icon name={icon} size={22} color={colors.onAccent} />
        </View>
        {badge}
      </View>
      <View style={{ gap: 2 }}>
        <Txt variant="bodyStrong" tone="onAccent" numberOfLines={2} style={{ fontWeight: '800', lineHeight: 20 }}>
          {name}
        </Txt>
        {caption ? (
          <Txt variant="small" tone="onAccent" numberOfLines={1} style={{ opacity: 0.85 }}>
            {caption}
          </Txt>
        ) : null}
      </View>
    </>
  );

  const base = [styles.tile, size === 'md' ? styles.medium : styles.grid, { backgroundColor: solid }, edge, style];
  if (!onPress) return <View style={base}>{body}</View>;
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={name} style={base} scaleTo={0.95} tapHaptic>
      {body}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: radius.lg, padding: space.md, justifyContent: 'space-between', overflow: 'hidden' },
  medium: { width: 124, height: 132 },
  grid: { flexBasis: '46%', flexGrow: 1, minHeight: 132, gap: space.lg },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: space.sm },
  iconChip: {
    width: 42,
    height: 42,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  blob: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    right: -40,
    top: -44,
    backgroundColor: 'rgba(255,255,255,0.11)',
  },
});
