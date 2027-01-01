import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { DifficultyPicker } from '@/components/difficulty';
import { FadeInUp, Pop, PressableScale } from '@/components/motion';
import { Button, Card, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useCategories, useCategoryLook } from '@/hooks/useCategories';
import { useFriends } from '@/hooks/useSocialData';
import { useT } from '@/i18n';
import { LEVEL_CHOICES, type LevelChoice } from '@/lib/difficulty';
import { DUEL_SIZE, type DuelCategory } from '@/lib/duel';
import { getApi, useIsLive } from '@/services/api';
import { haptic } from '@/services/haptics';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const ANYONE = 'anyone';

/** Pick a topic, a level and an opponent. `?friend=&category=&level=` pre-fills a rematch. */
function NewDuel() {
  const { colors } = useTheme();
  const { t } = useT();
  const look = useCategoryLook();
  const categories = useCategories();
  const topics: DuelCategory[] = ['mixed', ...categories.filter((c) => c.questions >= DUEL_SIZE).map((c) => c.id)];
  const params = useLocalSearchParams<{ friend?: string; category?: string; level?: string }>();
  const friends = useFriends().data?.friends ?? [];

  const [wanted, setCategory] = useState<DuelCategory>(params.category ?? 'mixed');
  // A rematch on a category that has been hidden since becomes a mixed one.
  const category = topics.includes(wanted) ? wanted : 'mixed';
  const [level, setLevel] = useState<LevelChoice>(() =>
    LEVEL_CHOICES.includes(params.level as LevelChoice) ? (params.level as LevelChoice) : 'mixed',
  );
  // null: nothing picked yet, so the first friend (or "Anyone", with no friends) is used.
  const [picked, setPicked] = useState<string | null>(() => params.friend ?? null);
  const who = picked && (picked === ANYONE || friends.some((f) => f.id === picked)) ? picked : (friends[0]?.id ?? ANYONE);
  const live = useIsLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const start = async () => {
    setBusy(true);
    setError(false);
    try {
      const duel = await getApi().duels.create({ category, level, opponent: who === ANYONE ? { open: true } : { friendId: who } });
      haptic.tap();
      router.replace({ pathname: '/duel/[id]', params: { id: duel.id } });
    } catch {
      haptic.error();
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={t('duel.new')} />

      <FadeInUp index={0} style={{ gap: 6 }}>
        <Txt variant="tiny" tone="muted">
          {t('duel.topic').toUpperCase()}
        </Txt>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.chips}>
          {topics.map((c) => {
            const active = c === category;
            // Each topic lights up in its own colour; "Mixed" takes the duel colour.
            const { name, icon, solid, fg } = look(c);
            return (
              <PressableScale
                key={c}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setCategory(c)}
                scaleTo={0.94}
                tapHaptic
                style={[
                  styles.chip,
                  { backgroundColor: active ? solid : colors.surface, borderColor: active ? solid : colors.border },
                ]}
              >
                <Icon name={icon} size={15} color={active ? colors.onAccent : fg} />
                <Txt variant="small" style={{ fontWeight: '700', color: active ? colors.onAccent : colors.text }}>
                  {name}
                </Txt>
              </PressableScale>
            );
          })}
        </ScrollView>
      </FadeInUp>

      <FadeInUp index={1}>
        <DifficultyPicker value={level} onChange={setLevel} />
      </FadeInUp>

      <FadeInUp index={2}>
        <Txt variant="heading">{t('duel.opponent')}</Txt>
      </FadeInUp>
      <Card style={{ gap: space.xs, padding: space.sm }}>
        {friends.map((f, i) => (
          <FadeInUp key={f.id} index={Math.min(3 + i, 10)}>
            <Choice selected={who === f.id} onPress={() => setPicked(f.id)} title={f.name} body={t(live ? 'duel.friendLive' : 'duel.friendBody')}>
              <Avatar name={f.name} />
            </Choice>
          </FadeInUp>
        ))}
        <FadeInUp index={Math.min(3 + friends.length, 10)}>
          <Choice selected={who === ANYONE} onPress={() => setPicked(ANYONE)} title={t('duel.anyone')} body={t('duel.anyoneBody')}>
            <View style={[styles.anyone, { backgroundColor: modeColors.duel }]}>
              <Icon name="share-social" size={18} color={colors.onAccent} />
            </View>
          </Choice>
        </FadeInUp>
      </Card>

      {friends.length === 0 && (
        <FadeInUp index={Math.min(4 + friends.length, 10)}>
          <Button small kind="secondary" icon="person-add" label={t('duel.addFriends')} onPress={() => router.push('/friends')} />
        </FadeInUp>
      )}

      <FadeInUp index={Math.min(5 + friends.length, 10)} style={{ gap: space.md }}>
        <Button label={t('duel.start')} icon="play" onPress={start} loading={busy} />
        {error && (
          <Txt variant="small" tone="danger" center>
            {t('league.actionFailed')}
          </Txt>
        )}
        <Txt variant="small" tone="muted" center>
          {t('lives.noLivesNeeded')}
        </Txt>
      </FadeInUp>
    </Screen>
  );
}

export default requireSignIn(NewDuel);

function Choice({
  selected,
  onPress,
  title,
  body,
  children,
}: {
  selected: boolean;
  onPress: () => void;
  title: string;
  body: string;
  children: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={title}
      onPress={onPress}
      scaleTo={0.98}
      tapHaptic
      style={[styles.choice, selected && { backgroundColor: colors.primarySoft }]}
    >
      {children}
      <View style={{ flex: 1 }}>
        <Txt variant="bodyStrong">{title}</Txt>
        <Txt variant="small" tone="muted">
          {body}
        </Txt>
      </View>
      <Pop trigger={selected}>
        <Icon name={selected ? 'radio-button-on' : 'radio-button-off'} color={selected ? colors.primary : colors.textMuted} />
      </Pop>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -space.lg },
  chips: { paddingHorizontal: space.lg, gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  choice: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.sm, borderRadius: radius.md },
  anyone: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
