import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { GAME_CARDS } from '@/components/games/catalog';
import { Icon, SectionHeader, Txt } from '@/components/ui';
import { useOpenGame } from '@/hooks/useOpenGame';
import { useT } from '@/i18n';
import type { DayGames } from '@/lib/games/common';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { SketchCard } from './CategoryTile';
import { ModeSketch } from './ModeSketch';

/**
 * The Games row on Home: one sketch tile per game. A tile opens that game's daily puzzle
 * (free, no life needed); "See all" goes to the Games tab for practice and rules.
 */
export function GamesPreview({ today }: { today: DayGames | undefined }) {
  const { colors } = useTheme();
  const { t } = useT();
  const open = useOpenGame();

  return (
    <View style={{ gap: space.md }}>
      <SectionHeader title={t('games.title')} actionLabel={t('common.seeAll')} onAction={() => router.navigate('/games')} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.row}>
        {GAME_CARDS.map((card) => {
          const done = card.ids.filter((x) => today?.[x.id]);
          const points = done.reduce((sum, x) => sum + (today?.[x.id]?.points ?? 0), 0);
          const allDone = done.length === card.ids.length;
          const status = allDone ? t('games.donePoints', { n: points }) : t('games.playToday');
          return (
            <SketchCard
              key={card.kind}
              sketch={<ModeSketch kind={card.kind} color={colors.primaryStrong} bg={colors.bg} />}
              icon={card.icon}
              title={t(card.title)}
              footer={
                <View
                  style={[
                    styles.status,
                    { borderColor: colors.primaryStrong },
                    allDone && { backgroundColor: colors.primaryStrong },
                  ]}
                >
                  <Icon name={allDone ? 'checkmark-circle' : 'play'} size={13} color={allDone ? colors.onAccent : colors.primary} />
                  <Txt variant="tiny" style={{ color: allDone ? colors.onAccent : colors.primary, fontWeight: '800' }}>
                    {status}
                  </Txt>
                </View>
              }
              accessibilityLabel={`${t(card.title)}, ${status}`}
              onPress={() => open.daily(card.kind)}
              style={styles.tile}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -space.lg },
  row: { paddingHorizontal: space.lg, gap: space.md },
  tile: { width: 148, height: 148 },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
});
