import { useEffect, useId, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { ClipPath, Defs, G, Path, Rect } from 'react-native-svg';

import { useLives } from '@/hooks/useEconomy';
import { useT } from '@/i18n';
import { formatCountdown } from '@/lib/clock';
import { MAX_LIVES } from '@/lib/lives';
import { useGame } from '@/store/useGameStore';
import { fixed, radius, type as typeScale } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { Pop, PressableScale, Shake } from './motion';

/** Rendered heart size in px for each size step. */
const HEART = { sm: 26, md: 34, lg: 42 } as const;

/** A heart in a 24×24 box, spanning y = 3 to 21.35. */
const HEART_PATH =
  'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z';
const HEART_TOP = 3;
const HEART_BOTTOM = 21.35;
const BAND_GAP = 0.9;
const BAND_HEIGHT = (HEART_BOTTOM - HEART_TOP - BAND_GAP * (MAX_LIVES - 1)) / MAX_LIVES;
/** A lost life: a dark, dimmed red that still keeps the white number readable. */
const BAND_DIM = '#5E2523';

/**
 * Lives as one heart filled like a battery: one band per life, stacked bottom to top.
 * A lost life dims the top lit band, and the number of lives left sits in the middle.
 */
function BatteryHeart({ lives, px }: { lives: number; px: number }) {
  const { colors } = useTheme();
  const clipId = useId().replace(/:/g, '');
  return (
    <View style={{ width: px, height: px }}>
      <Svg width={px} height={px} viewBox="0 0 24 24">
        <Defs>
          <ClipPath id={clipId}>
            <Path d={HEART_PATH} />
          </ClipPath>
        </Defs>
        <G clipPath={`url(#${clipId})`}>
          {Array.from({ length: MAX_LIVES }, (_, i) => {
            // Band 0 is the bottom one, so the battery drains from the top down.
            const y = HEART_BOTTOM - (i + 1) * BAND_HEIGHT - i * BAND_GAP;
            return (
              <Rect
                key={i}
                x={0}
                y={y}
                width={24}
                height={BAND_HEIGHT}
                fill={i < lives ? colors.dangerStrong : BAND_DIM}
              />
            );
          })}
        </G>
        <Path d={HEART_PATH} fill="none" stroke={colors.dangerStrong} strokeWidth={1.1} />
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.heartCenter, { pointerEvents: 'none' }]}>
        <Text style={[styles.heartNumber, { fontSize: Math.round(px * 0.42), lineHeight: Math.round(px * 0.5) }]}>
          {lives}
        </Text>
      </View>
    </View>
  );
}

/**
 * Lives as a battery heart (see `BatteryHeart`).
 * Shakes when a life goes, pops when one comes back, and counts down to the next refill.
 */
export function Hearts({
  size = 'sm',
  showTimer = true,
  onPress,
}: {
  size?: keyof typeof HEART;
  showTimer?: boolean;
  onPress?: () => void;
}) {
  const { colors } = useTheme();
  const { t } = useT();
  const { lives, nextAt, now } = useLives();
  const px = HEART[size];
  const label = `${t('home.lives')}: ${lives}/${MAX_LIVES}`;

  // Count losses and gains separately, so a lost life shakes and a returned one pops.
  const [moves, setMoves] = useState({ lost: 0, gained: 0 });
  const previous = useRef(lives);
  useEffect(() => {
    const before = previous.current;
    previous.current = lives;
    if (lives < before) setMoves((m) => ({ ...m, lost: m.lost + 1 }));
    else if (lives > before) setMoves((m) => ({ ...m, gained: m.gained + 1 }));
  }, [lives]);

  const row = (
    <Shake trigger={moves.lost}>
      <Pop trigger={moves.gained} style={styles.row}>
        <BatteryHeart lives={lives} px={px} />
        {showTimer && nextAt ? (
          <Text style={[typeScale.small, styles.timer, { color: colors.textMuted }]}>{formatCountdown(nextAt - now)}</Text>
        ) : null}
      </Pop>
    </Shake>
  );

  if (!onPress) {
    return (
      <View accessible accessibilityLabel={label}>
        {row}
      </View>
    );
  }
  return (
    <PressableScale onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={label}>
      {row}
    </PressableScale>
  );
}

/**
 * A coin amount. With no `amount` it shows the player's balance and pops when it changes.
 * `onColor` is the white chip used inside coloured hero blocks.
 */
export function CoinChip({
  amount,
  prefix = '',
  variant = 'soft',
  size = 'md',
}: {
  amount?: number;
  prefix?: string;
  variant?: 'soft' | 'onColor';
  size?: 'sm' | 'md';
}) {
  const { colors } = useTheme();
  const balance = useGame((s) => s.coins);
  const value = amount ?? balance;
  const onColor = variant === 'onColor';
  return (
    <Pop trigger={value}>
      <View
        style={[
          styles.chip,
          size === 'sm' && styles.chipSmall,
          { backgroundColor: onColor ? fixed.white : colors.goldSoft },
        ]}
      >
        <View style={[styles.coin, { backgroundColor: onColor ? '#E2A400' : colors.gold }]} />
        <Text
          style={[
            typeScale.small,
            { fontWeight: '800', fontVariant: ['tabular-nums'], color: onColor ? fixed.ink : colors.text },
          ]}
        >
          {prefix}
          {value}
        </Text>
      </View>
    </Pop>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heartCenter: { alignItems: 'center', justifyContent: 'center', paddingBottom: '8%' },
  heartNumber: {
    color: '#ffffff',
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(0,0,0,0.35)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  timer: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill,
    alignSelf: 'flex-start',
  },
  chipSmall: { paddingHorizontal: 9, paddingVertical: 4 },
  coin: { width: 12, height: 12, borderRadius: 6 },
});
