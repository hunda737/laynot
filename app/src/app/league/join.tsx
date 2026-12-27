import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { FadeInUp, PopIn, Shake } from '@/components/motion';
import { Button, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useT, type StringKey } from '@/i18n';
import { normalizeLinkCode } from '@/lib/codes';
import { inviteFromText } from '@/lib/invite';
import { getApi, wantsLive } from '@/services/api';
import { haptic } from '@/services/haptics';
import { pasteText } from '@/services/share';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const REFUSALS = {
  bad_invite: 'league.badCode',
  not_found: 'league.gone',
  closed: 'league.gone',
  full: 'league.full',
} as const satisfies Record<string, StringKey>;

/** Paste an invite, or arrive here from an invite link with `?c=` filled in. */
function JoinLeague() {
  const { colors } = useTheme();
  const { t } = useT();
  const params = useLocalSearchParams<{ c?: string }>();
  const [text, setText] = useState(() => (params.c ? normalizeLinkCode(params.c) : ''));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts failed attempts, so the field shakes again each time.
  const [fails, setFails] = useState(0);

  const fail = (message: string) => {
    haptic.error();
    setError(message);
    setFails((n) => n + 1);
  };

  const join = async () => {
    setBusy(true);
    try {
      const result = await getApi().leagues.join(wantsLive() ? inviteFromText('league', text) : text.trim());
      if (!result.ok) return fail(t(REFUSALS[result.reason]));
      if (result.already) return fail(t('league.already'));
      haptic.success();
      router.replace({ pathname: '/league/[id]', params: { id: result.league.id } });
    } catch {
      fail(t('league.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={t('league.joinTitle')} />
      <View style={styles.intro}>
        <PopIn>
          <View style={[styles.icon, { backgroundColor: modeColors.duel }]}>
            <Icon name="shield" size={36} color={colors.onAccent} />
          </View>
        </PopIn>
        <FadeInUp index={1}>
          <Txt tone="muted" center>
            {t('league.joinBody')}
          </Txt>
        </FadeInUp>
      </View>
      <FadeInUp index={2} style={{ gap: space.md }}>
        <Shake trigger={fails}>
          <Field
            label={t('league.codeLabel')}
            value={text}
            onChangeText={(v) => {
              setText(v);
              setError(null);
            }}
            placeholder="LAYNOT-L:1.…"
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            error={error}
          />
        </Shake>
        <Button
          small
          kind="secondary"
          icon="clipboard-outline"
          label={t('league.paste')}
          onPress={async () => {
            const pasted = await pasteText();
            if (pasted) {
              setText(pasted);
              setError(null);
            }
          }}
        />
      </FadeInUp>
      <FadeInUp index={3}>
        <Button label={t('league.joinCta')} icon="enter-outline" onPress={join} disabled={text.trim().length === 0} loading={busy} />
      </FadeInUp>
    </Screen>
  );
}

export default requireSignIn(JoinLeague, 'league');

const styles = StyleSheet.create({
  intro: { alignItems: 'center', gap: space.md, paddingVertical: space.md },
  icon: { width: 72, height: 72, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
