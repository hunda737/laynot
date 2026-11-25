import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { CATEGORIES, type CategoryId } from '@/data/questions';
import { useT, type StringKey } from '@/i18n';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { CategorySketch } from './CategorySketch';
import { PressableScale } from './motion';
import { Icon, Txt, type IconName } from './ui';

const ICONS = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.icon])) as Record<CategoryId, string>;

/**
 * A category tile. `sm` is an icon-only block of the category's colour (decoration); the larger
 * sizes show the category's line sketch. `md` is the fixed-size tile in a sideways scroller,
 * `grid` stretches to fill a grid cell.
 */
export function CategoryTile({
  id,
  size = 'md',
  caption,
  badge,
  onPress,
  style,
}: {
  id: CategoryId;
  size?: 'sm' | 'md' | 'grid';
  caption?: string;
  /** Shown in the top-right corner, e.g. a "Sponsored" badge. */
  badge?: ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { cat, scheme, colors } = useTheme();
  const { t } = useT();
  const name = t(`cat.${id}` as StringKey);
  const edge = scheme === 'dark' && { borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' };
  const icon = ICONS[id] as IconName;

  if (size === 'sm') {
    return (
      <View style={[styles.small, { backgroundColor: cat[id].solid }, edge, style]}>
        <Icon name={icon} size={26} color={colors.onAccent} />
      </View>
    );
  }

  return (
    <SketchCard
      sketch={<CategorySketch id={id} color={colors.primaryStrong} bg={colors.bg} />}
      icon={icon}
      title={name}
      caption={caption}
      badge={badge}
      onPress={onPress}
      style={[size === 'md' ? styles.medium : styles.grid, style]}
    />
  );
}

/**
 * A page-coloured card with a thin brand edge and an ink sketch behind it: the look shared by
 * everything you can pick (categories, games, modes, episodes). An icon chip and `badge` sit at
 * the top, the title, caption and `footer` at the bottom. Size it with `style`.
 */
export function SketchCard({
  sketch,
  icon,
  title,
  caption,
  captionLines = 1,
  badge,
  footer,
  accessibilityLabel,
  onPress,
  style,
}: {
  /** The sketch layer, e.g. `<CategorySketch>` or `<ModeSketch>`. */
  sketch: ReactNode;
  icon: IconName;
  title: string;
  caption?: string;
  captionLines?: number;
  /** Shown in the top-right corner, e.g. a "Sponsored" badge. */
  badge?: ReactNode;
  /** Shown under the caption, e.g. a status pill. */
  footer?: ReactNode;
  accessibilityLabel?: string;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { scheme, colors } = useTheme();
  // The card sits on the page colour, so its text uses the page's text colour, with a shadow
  // that lifts it off the sketch lines: dark on a dark page, a light halo on a light one.
  const textLift = scheme === 'dark' ? styles.liftDark : styles.liftLight;

  const body = (
    <>
      {sketch}
      <View style={styles.top}>
        <View
          style={[
            styles.iconChip,
            {
              // On a light page the white icon needs a solid chip behind it to show.
              backgroundColor: scheme === 'dark' ? `${colors.primaryStrong}26` : colors.primaryStrong,
              borderColor: `${colors.primaryStrong}80`,
            },
          ]}
        >
          <Icon name={icon} size={22} color={colors.onAccent} />
        </View>
        {badge}
      </View>
      <View style={{ gap: 2 }}>
        <Txt variant="bodyStrong" numberOfLines={2} style={[{ fontWeight: '800', lineHeight: 20 }, textLift]}>
          {title}
        </Txt>
        {caption ? (
          <Txt variant="small" numberOfLines={captionLines} style={[{ opacity: 0.9 }, textLift]}>
            {caption}
          </Txt>
        ) : null}
        {footer ? <View style={styles.footer}>{footer}</View> : null}
      </View>
    </>
  );

  const base = [
    styles.tile,
    // One thin edge in the brand colour, the same on every card.
    { backgroundColor: colors.bg, borderColor: `${colors.primaryStrong}80` },
    style,
  ];
  if (!onPress) return <View style={base}>{body}</View>;
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      style={base}
      scaleTo={0.95}
      tapHaptic
    >
      {body}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  small: { width: 64, height: 64, borderRadius: radius.md + 4, alignItems: 'center', justifyContent: 'center' },
  tile: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: space.md,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  medium: { width: 124, height: 132 },
  grid: { flexBasis: '46%', flexGrow: 1, minHeight: 132, gap: space.lg },
  footer: { marginTop: space.xs, alignSelf: 'flex-start' },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: space.sm },
  iconChip: {
    width: 42,
    height: 42,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liftDark: {
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  liftLight: {
    textShadowColor: 'rgba(255,255,255,0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
});
