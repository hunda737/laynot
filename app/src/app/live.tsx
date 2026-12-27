import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { FadeInUp, PopIn, Shake } from '@/components/motion';
import { Badge, Button, Card, HeroCard, Icon, Screen, TopBar, Txt, type IconName } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useT, type StringKey } from '@/i18n';
import { isRoomCode } from '@/lib/live';
import { getApi, useIsLive } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { modeColors, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function LiveHome() {
  const serverMode = useIsLive();
  const { colors } = useTheme();
  const { t } = useT();
  const stats = useGame((s) => s.liveStats);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Counts failed attempts, so the field shakes again each time.
  const [fails, setFails] = useState(0);
  const [busy, setBusy] = useState<'host' | 'join' | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);

  const fail = (message: string) => {
    setFails((n) => n + 1);
    setError(message);
  };

  const host = async () => {
    setBusy('host');
    setHostError(null);
    try {
      // The server issues the code, so two rooms can never share one.
      const room = await getApi().rooms.create();
      router.push({ pathname: '/live/[code]', params: { code: room.code } });
    } catch {
      setHostError(t('live.createFailed'));
    } finally {
      setBusy(null);
    }
  };

  const join = async () => {
    if (!isRoomCode(code)) return fail(t('live.badCode'));
    setBusy('join');
    try {
      const found = await getApi().rooms.lookup(code);
      if (!found.ok) {
        const reasons: Record<typeof found.reason, StringKey> = {
          not_found: 'live.err.notFound',
          full: 'live.err.full',
          started: 'live.err.started',
          closed: 'live.err.closed',
        };
        return fail(t(reasons[found.reason]));
      }
      router.push({ pathname: '/live/[code]', params: { code } });
    } catch {
      fail(t('live.joinFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen>
      <TopBar title={t('live.title')} />
      <PopIn>
        <HeroCard color={modeColors.live} align="center" pattern="rings">
          <View style={styles.heroIcon}>
            <Icon name="people" size={30} color={colors.onAccent} />
          </View>
          <Txt tone="onAccent" center>
            {t('live.home')}
          </Txt>
          {stats.played > 0 && (
            <View style={{ marginTop: space.xs }}>
              <Badge
                icon="trophy"
                label={t('live.stats', { played: stats.played, wins: stats.wins })}
                bg="rgba(255,255,255,0.2)"
                fg={colors.onAccent}
              />
            </View>
          )}
        </HeroCard>
      </PopIn>

      <FadeInUp index={1}>
        <Card>
          <CardHead icon="radio" title={t('live.host')} body={t('live.hostBody')} />
          <Button label={busy === 'host' ? t('live.creating') : t('live.host')} icon="radio" disabled={busy !== null} onPress={host} />
          {hostError && (
            <Txt variant="small" tone="danger">
              {hostError}
            </Txt>
          )}
        </Card>
      </FadeInUp>

      <FadeInUp index={2}>
        <Card>
          <CardHead icon="keypad" title={t('live.join')} />
          <Shake trigger={fails}>
            <Field
              label={t('live.joinBody')}
              value={code}
              onChangeText={(v) => {
                setCode(v.replace(/\D/g, '').slice(0, 4));
                setError(null);
              }}
              placeholder="0000"
              keyboardType="number-pad"
              maxLength={4}
              onSubmitEditing={join}
              error={error}
              style={{ letterSpacing: 8, textAlign: 'center', fontSize: 22 }}
            />
          </Shake>
          <Button
            label={busy === 'join' ? t('live.checking') : t('live.joinCta')}
            kind="secondary"
            icon="enter-outline"
            onPress={join}
            disabled={code.length !== 4 || busy !== null}
          />
        </Card>
      </FadeInUp>

      {!serverMode && (
        <FadeInUp index={3}>
          <Txt variant="small" tone="muted" center>
            {t('live.demoNote')}
          </Txt>
        </FadeInUp>
      )}
    </Screen>
  );
}

export default requireSignIn(LiveHome);

function CardHead({ icon, title, body }: { icon: IconName; title: string; body?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.cardHead}>
      <View style={[styles.cardIcon, { backgroundColor: modeColors.live }]}>
        <Icon name={icon} size={18} color={colors.onAccent} />
      </View>
      <View style={{ flex: 1 }}>
        <Txt variant="heading">{title}</Txt>
        {body ? (
          <Txt variant="small" tone="muted">
            {body}
          </Txt>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heroIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cardIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
