import { StyleSheet, View } from 'react-native';

import { useT, WEEKDAY_LETTERS } from '@/i18n';
import type { StripDay } from '@/lib/streak';
import { space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { PopIn, Pulse } from './motion';
import { Icon, Txt } from './ui';

const DOT = 30;
const DOT_ON_COLOR = 26;

/**
 * This week at a glance, Monday to Sunday: a flame on each day of the live streak,
 * a ring around today. When the streak is about to end, today's ring turns gold and pulses.
 * `onColor` draws it in white, for use inside a coloured hero card.
 */
export function WeekStreak({
  days,
  streak,
  atRisk,
  onColor,
}: {
  days: StripDay[];
  streak: number;
  atRisk: boolean;
  onColor?: boolean;
}) {
  const { colors } = useTheme();
  const { t, lang } = useT();
  const letters = WEEKDAY_LETTERS[lang];

  const size = onColor ? DOT_ON_COLOR : DOT;
  const dot = { width: size, height: size, borderRadius: size / 2 };
  const icon = onColor ? 14 : 16;
  const ringColor = atRisk ? colors.gold : onColor ? colors.onAccent : colors.primary;

  const flameColor = onColor ? colors.onAccent : streak > 0 ? colors.primary : colors.textMuted;
  const headTone = atRisk ? 'gold' : onColor ? 'onAccent' : 'text';

  return (
    <View style={{ gap: onColor ? space.sm : space.md }}>
      <View style={styles.head}>
        <Icon name="flame" size={18} color={atRisk && onColor ? colors.gold : flameColor} />
        <Txt variant="small" style={{ fontWeight: '800', flex: 1 }} tone={headTone} numberOfLines={2}>
          {atRisk
            ? t('home.atRisk', { n: streak })
            : streak > 0
              ? t('home.streakDays', { n: streak })
              : t('home.streakStart')}
        </Txt>
      </View>

      <View style={styles.row}>
        {days.map((d, i) => (
          <View key={d.day} style={styles.cell}>
            <Txt
              variant="tiny"
              tone={onColor ? 'onAccent' : d.isToday ? 'text' : 'muted'}
              style={{ letterSpacing: 0, opacity: onColor && !d.isToday ? 0.75 : 1 }}
            >
              {letters[i]}
            </Txt>
            <PopIn index={i} delay={120}>
              <Pulse active={d.state === 'today' && atRisk}>
                {d.state === 'streak' ? (
                  <View style={[styles.dot, dot, { backgroundColor: onColor ? colors.onAccent : colors.primary }]}>
                    <Icon name="flame" size={icon} color={onColor ? colors.primaryStrong : colors.onPrimary} />
                  </View>
                ) : d.state === 'played' ? (
                  <View style={[styles.dot, dot, { backgroundColor: onColor ? 'rgba(255,255,255,0.3)' : colors.primarySoft }]}>
                    <Icon name="checkmark" size={icon} color={onColor ? colors.onAccent : colors.primary} />
                  </View>
                ) : d.state === 'today' ? (
                  <View
                    style={[
                      styles.dot,
                      dot,
                      { borderWidth: 2.5, borderColor: ringColor, backgroundColor: onColor ? 'transparent' : colors.surface },
                    ]}
                  >
                    <View style={[styles.pip, { backgroundColor: ringColor }]} />
                  </View>
                ) : d.state === 'missed' ? (
                  <View style={[styles.dot, dot, { backgroundColor: onColor ? 'rgba(255,255,255,0.15)' : colors.surfaceAlt }]}>
                    <View style={[styles.pip, { backgroundColor: onColor ? 'rgba(255,255,255,0.35)' : colors.border }]} />
                  </View>
                ) : (
                  <View
                    style={[
                      styles.dot,
                      dot,
                      { borderWidth: 1.5, borderColor: onColor ? 'rgba(255,255,255,0.3)' : colors.border },
                    ]}
                  />
                )}
              </Pulse>
            </PopIn>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  cell: { alignItems: 'center', gap: 6, flex: 1 },
  dot: { alignItems: 'center', justifyContent: 'center' },
  pip: { width: 6, height: 6, borderRadius: 3 },
});
