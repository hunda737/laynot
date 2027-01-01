import { router } from 'expo-router';
import { Linking, StyleSheet, View } from 'react-native';

import { FadeInUp } from '@/components/motion';
import { Button, Screen, TopBar, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import type { StartTarget } from '@/lib/startParam';
import { liveOnly } from '@/services/api';
import { botLink, inviteLink, isTelegram, openTelegram } from '@/services/telegram';
import { useGame } from '@/store/useGameStore';
import { space } from '@/theme/tokens';

const close = () => (router.canGoBack() ? router.back() : router.replace('/home'));

/**
 * Accounts only work inside Telegram, so in Live mode a signed-out player is sent there. With an `invite`
 * the link opens that duel, league, room, friend or referral. Inside Telegram this only shows when the
 * launch was refused (usually too old), and opening the link again fixes it.
 */
export function OpenInTelegram({ invite = null }: { invite?: StartTarget | null }) {
  const { t } = useT();
  const setDataSource = useGame((s) => s.setDataSource);
  const link = invite ? inviteLink(invite) : botLink();
  const inside = isTelegram();

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar title={t('openTg.title')} onLeft={close} />
      <FadeInUp style={styles.step}>
        <Txt tone="muted">{t(inside ? 'openTg.reopen' : invite ? 'openTg.inviteBody' : 'openTg.body')}</Txt>
        {link ? (
          <View style={{ gap: space.sm }}>
            <Button
              label={t('openTg.cta')}
              icon="paper-plane"
              onPress={() => (inside ? openTelegram(link) : void Linking.openURL(link).catch(() => {}))}
            />
            {/* Shown as text too: the player may want to open it on another device. */}
            <Txt variant="small" tone="muted" center selectable>
              {link}
            </Txt>
          </View>
        ) : (
          <Txt>{t('openTg.noLink')}</Txt>
        )}
        {invite && invite.kind !== 'event' && (
          <Txt variant="small" center selectable>
            {t('openTg.code', { code: invite.code })}
          </Txt>
        )}
        {!liveOnly && (
          <Button
            label={t('live.useDemo')}
            kind="secondary"
            onPress={() => {
              setDataSource('demo');
              close();
            }}
          />
        )}
      </FadeInUp>
    </Screen>
  );
}

const styles = StyleSheet.create({ step: { gap: space.lg } });
