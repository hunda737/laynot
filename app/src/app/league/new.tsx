import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { FadeInUp, PopIn, Shake } from '@/components/motion';
import { Button, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useT } from '@/i18n';
import { LEAGUE_NAME_MAX, LEAGUE_NAME_MIN } from '@/lib/league';
import { getApi } from '@/services/api';
import { haptic } from '@/services/haptics';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function NewLeague() {
  const { colors } = useTheme();
  const { t } = useT();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts failed attempts, so the field shakes again each time.
  const [fails, setFails] = useState(0);

  const create = async () => {
    const trimmed = name.trim();
    if (trimmed.length < LEAGUE_NAME_MIN || trimmed.length > LEAGUE_NAME_MAX) {
      setFails((n) => n + 1);
      return setError(t('league.nameInvalid'));
    }
    setBusy(true);
    try {
      const league = await getApi().leagues.create(trimmed);
      haptic.success();
      router.replace({ pathname: '/league/[id]', params: { id: league.id } });
    } catch {
      haptic.error();
      setFails((n) => n + 1);
      setError(t('league.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={t('league.newTitle')} />
      <View style={styles.intro}>
        <PopIn>
          <View style={[styles.icon, { backgroundColor: modeColors.duel }]}>
            <Icon name="shield" size={36} color={colors.onAccent} />
          </View>
        </PopIn>
        <FadeInUp index={1}>
          <Txt tone="muted" center>
            {t('league.newBody')}
          </Txt>
        </FadeInUp>
      </View>
      <FadeInUp index={2}>
        <Shake trigger={fails}>
          <Field
            label={t('league.nameLabel')}
            value={name}
            onChangeText={(v) => {
              setName(v);
              setError(null);
            }}
            placeholder={t('league.namePlaceholder')}
            maxLength={LEAGUE_NAME_MAX}
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={create}
            error={error}
          />
        </Shake>
      </FadeInUp>
      <FadeInUp index={3}>
        <Button label={t('league.create')} icon="add" onPress={create} loading={busy} />
      </FadeInUp>
    </Screen>
  );
}

export default requireSignIn(NewLeague);

const styles = StyleSheet.create({
  intro: { alignItems: 'center', gap: space.md, paddingVertical: space.md },
  icon: { width: 72, height: 72, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
