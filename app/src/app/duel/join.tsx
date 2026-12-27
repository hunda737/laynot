import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { Field } from '@/components/Field';
import { FadeInUp, Shake } from '@/components/motion';
import { Button, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useT, type StringKey } from '@/i18n';
import { normalizeLinkCode } from '@/lib/codes';
import { inviteFromText } from '@/lib/invite';
import { getApi, wantsLive } from '@/services/api';
import { haptic } from '@/services/haptics';
import { pasteText } from '@/services/share';
import { space } from '@/theme/tokens';

const REFUSALS = {
  bad_invite: 'duel.badCode',
  own: 'duel.own',
  already: 'duel.already',
  not_found: 'duel.unknownReply',
  taken: 'duel.taken',
  expired: 'duel.expired',
} as const satisfies Record<string, StringKey>;

/** Accept a duel from a pasted invite, or from a duel link with `?c=` filled in. */
function JoinDuel() {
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

  const open = async () => {
    setBusy(true);
    try {
      const result = await getApi().duels.join(wantsLive() ? inviteFromText('duel', text) : text.trim());
      if (!result.ok) return fail(t(REFUSALS[result.reason]));
      haptic.success();
      router.replace({ pathname: '/duel/[id]', params: { id: result.duel.id } });
    } catch {
      fail(t('league.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={t('duel.joinTitle')} />
      <FadeInUp index={0}>
        <Txt tone="muted">{t('duel.joinBody')}</Txt>
      </FadeInUp>
      <FadeInUp index={1} style={{ gap: space.md }}>
        <Shake trigger={fails}>
          <Field
            label={t('duel.codeLabel')}
            value={text}
            onChangeText={(v) => {
              setText(v);
              setError(null);
            }}
            placeholder="LAYNOT:1.…"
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
      <FadeInUp index={2}>
        <Button label={t('duel.accept')} icon="flash" onPress={open} disabled={text.trim().length === 0} loading={busy} />
      </FadeInUp>
    </Screen>
  );
}

export default requireSignIn(JoinDuel, 'duel');
