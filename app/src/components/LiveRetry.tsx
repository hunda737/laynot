import { StyleSheet, View } from 'react-native';

import { Button, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import { liveOnly } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';
import { space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** Shown at launch in Live mode when the server can't be reached. Not inside the navigator, so it uses no router. */
export function LiveRetry() {
  const { colors } = useTheme();
  const { t } = useT();
  const start = useSession((s) => s.start);
  const setDataSource = useGame((s) => s.setDataSource);
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <Txt variant="title" style={styles.center}>
        {t('live.retryTitle')}
      </Txt>
      <Txt tone="muted" style={styles.center}>
        {t('live.retryBody')}
      </Txt>
      <View style={styles.buttons}>
        <Button label={t('live.retry')} onPress={() => void start()} />
        {!liveOnly && <Button label={t('live.useDemo')} kind="secondary" onPress={() => setDataSource('demo')} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  center: { textAlign: 'center' },
  buttons: { alignSelf: 'stretch', gap: space.sm, marginTop: space.md },
});
