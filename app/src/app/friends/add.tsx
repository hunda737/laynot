import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { FadeInUp, PopIn, Shake } from '@/components/motion';
import { Button, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useT, type StringKey } from '@/i18n';
import { parseReferralCode } from '@/lib/referral';
import { getApi } from '@/services/api';
import { haptic } from '@/services/haptics';
import { pasteText } from '@/services/share';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const REFUSALS = {
  bad_code: 'friends.badCode',
  unknown_code: 'friends.unknownCode',
  self: 'friends.self',
  already: 'friends.already',
  full: 'friends.full',
} as const satisfies Record<string, StringKey>;

/** Add a friend by pasting their code or link, or by arriving here from a friend link (`?c=`). */
function AddFriend() {
  const { colors } = useTheme();
  const { t } = useT();
  const params = useLocalSearchParams<{ c?: string }>();
  const [text, setText] = useState(params.c ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fails, setFails] = useState(0);

  const fail = (message: string) => {
    haptic.error();
    setError(message);
    setFails((n) => n + 1);
  };

  const add = async () => {
    const code = parseReferralCode(text);
    if (!code) return fail(t('friends.badCode'));
    setBusy(true);
    try {
      const result = await getApi().friends.add(code);
      if (!result.ok) return fail(t(REFUSALS[result.reason]));
      haptic.success();
      router.replace('/friends');
    } catch {
      fail(t('league.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={t('friends.add')} />
      <View style={styles.intro}>
        <PopIn>
          <View style={[styles.icon, { backgroundColor: modeColors.duel }]}>
            <Icon name="person-add" size={36} color={colors.onAccent} />
          </View>
        </PopIn>
        <FadeInUp index={1}>
          <Txt tone="muted" center>
            {t('friends.addBody')}
          </Txt>
        </FadeInUp>
      </View>
      <FadeInUp index={2} style={{ gap: space.md }}>
        <Shake trigger={fails}>
          <Field
            label={t('friends.codeLabel')}
            value={text}
            onChangeText={(v) => {
              setText(v);
              setError(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={add}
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
        <Button label={t('friends.addCta')} icon="person-add" onPress={add} disabled={text.trim().length === 0} loading={busy} />
      </FadeInUp>
    </Screen>
  );
}

export default requireSignIn(AddFriend, 'friend');

const styles = StyleSheet.create({
  intro: { alignItems: 'center', gap: space.md, paddingVertical: space.md },
  icon: { width: 72, height: 72, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
