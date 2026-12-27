import { router } from 'expo-router';
import { Linking, StyleSheet, View } from 'react-native';

import { FadeInUp } from '@/components/motion';
import { Button, Screen, TopBar, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import { botLink } from '@/services/telegram';
import { useGame } from '@/store/useGameStore';
import { space } from '@/theme/tokens';

const close = () => (router.canGoBack() ? router.back() : router.replace('/home'));

/** Sign-up in Live mode outside Telegram (a browser, or the phone app): accounts only work inside Telegram. */
export function OpenInTelegram() {
  const { t } = useT();
  const setDataSource = useGame((s) => s.setDataSource);
  const link = botLink();

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar title={t('openTg.title')} onLeft={close} />
      <FadeInUp style={styles.step}>
        <Txt tone="muted">{t('openTg.body')}</Txt>
        {link ? (
          <View style={{ gap: space.sm }}>
            <Button label={t('openTg.cta')} icon="paper-plane" onPress={() => void Linking.openURL(link).catch(() => {})} />
            {/* Shown as text too: the player may want to open it on another device. */}
            <Txt variant="small" tone="muted" center selectable>
              {link}
            </Txt>
          </View>
        ) : (
          <Txt>{t('openTg.noLink')}</Txt>
        )}
        <Button
          label={t('live.useDemo')}
          kind="secondary"
          onPress={() => {
            setDataSource('demo');
            close();
          }}
        />
      </FadeInUp>
    </Screen>
  );
}

const styles = StyleSheet.create({ step: { gap: space.lg } });
