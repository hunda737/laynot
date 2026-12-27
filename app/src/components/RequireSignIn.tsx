import { useLocalSearchParams } from 'expo-router';
import type { ComponentType, ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { OpenInTelegram } from '@/components/OpenInTelegram';
import { Button, Screen, TopBar, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import { signInGate } from '@/lib/signInGate';
import { inviteTarget } from '@/lib/invite';
import type { StartKind, StartTarget } from '@/lib/startParam';
import { useWantsLive } from '@/services/api';
import { useSession } from '@/store/useSessionStore';
import { space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/**
 * Friends, leagues, duels, rooms and invites belong to an account on the server. In Live this waits for
 * sign-in before showing them, and sends a signed-out player to Telegram with the invite kept in the link.
 * In Demo it does nothing.
 */
export function RequireSignIn({ invite = null, children }: { invite?: StartTarget | null; children: ReactNode }) {
  const gate = signInGate(useWantsLive(), useSession((s) => s.status));
  const start = useSession((s) => s.start);
  const { colors } = useTheme();
  const { t } = useT();

  if (gate === 'open') return children;
  if (gate === 'telegram') return <OpenInTelegram invite={invite} />;
  if (gate === 'wait') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <Screen>
      <TopBar title={t('live.retryTitle')} />
      <View style={{ gap: space.lg }}>
        <Txt tone="muted">{t('live.retryBody')}</Txt>
        <Button label={t('live.retry')} onPress={() => void start()} />
      </View>
    </Screen>
  );
}

/** `RequireSignIn` around a whole screen. `invite` names the kind of invite its link parameter carries. */
export function requireSignIn(Content: ComponentType, invite?: StartKind) {
  return function SignedInScreen() {
    const params = useLocalSearchParams<{ c?: string; code?: string }>();
    const target = invite ? inviteTarget(invite, invite === 'room' ? params.code : params.c) : null;
    return (
      <RequireSignIn invite={target}>
        <Content />
      </RequireSignIn>
    );
  };
}
