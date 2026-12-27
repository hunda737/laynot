import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { FadeInUp, PressableScale } from '@/components/motion';
import { Button, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { useT, type StringKey } from '@/i18n';
import type { ProfileEdits } from '@/lib/completeProfile';
import type { Me } from '@/services/api/contracts';
import { haptic } from '@/services/haptics';
import { saveDetails, sharePhone, type ShareResult } from '@/services/telegramProfile';
import { useSession } from '@/store/useSessionStore';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const close = () => (router.canGoBack() ? router.back() : router.replace('/home'));

const NOTES: Record<Exclude<ShareResult, 'saved'>, StringKey> = {
  declined: 'tgProfile.declined',
  unsupported: 'tgProfile.unsupported',
  pending: 'tgProfile.pending',
};

/**
 * Sign-up inside Telegram. The player already has an account, so this only completes it: the number comes
 * from Telegram (never typed, and final once saved), the name and 18+ can be changed at any time. It never
 * offers a text-message code: that would sign them in to a different account.
 */
export function TelegramProfileStep() {
  const { colors } = useTheme();
  const { t } = useT();
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const start = useSession((s) => s.start);

  // Signed out (from Settings, say): Telegram can sign them straight back in.
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current || status !== 'signedOut') return;
    tried.current = true;
    void start();
  }, [status, start]);

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar title={t(user?.phone ? 'tgProfile.edit' : 'tgProfile.title')} onLeft={close} />
      {user ? (
        <ProfileForm user={user} />
      ) : status === 'signedOut' || status === 'error' ? (
        <View style={styles.step}>
          <Txt tone="muted">{t(status === 'error' ? 'signup.serverDown' : 'tgProfile.reopen')}</Txt>
          <Button label={t('live.retry')} onPress={() => void start()} />
        </View>
      ) : (
        <ActivityIndicator color={colors.primary} />
      )}
    </Screen>
  );
}

function ProfileForm({ user }: { user: Me }) {
  const { colors } = useTheme();
  const { t } = useT();
  const [name, setName] = useState(user.displayName);
  const [adult, setAdult] = useState(user.adult);
  const [busy, setBusy] = useState<'save' | 'share' | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [note, setNote] = useState<StringKey | null>(null);
  // Everything changed on this screen so far, in case the number moves the player to an older account.
  const edits = useRef<ProfileEdits>({});
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const submit = async (share: boolean) => {
    // An unchanged name is fine even if it is one letter long: Telegram allows that.
    if (name.trim() !== user.displayName && name.trim().length < 2) return setNameError(t('signup.invalidName'));
    setNameError(null);
    setNote(null);
    setBusy(share ? 'share' : 'save');
    try {
      edits.current = { ...edits.current, ...(await saveDetails(user, { name, adult })) };
      const result = share ? await sharePhone(user, edits.current, { stopped: () => gone.current }) : 'saved';
      if (gone.current) return;
      if (result === 'saved') {
        haptic.success();
        close();
      } else setNote(NOTES[result]);
    } catch {
      if (gone.current) return;
      haptic.error();
      setNote('tgProfile.saveFailed');
    } finally {
      if (!gone.current) setBusy(null);
    }
  };

  return (
    <FadeInUp style={styles.step}>
      {!user.phone && <Txt tone="muted">{t('tgProfile.body')}</Txt>}
      <Field label={t('signup.name')} value={name} onChangeText={setName} error={nameError} autoCapitalize="words" maxLength={40} />
      {user.phone && (
        <View style={{ gap: space.sm }}>
          <Txt variant="small" style={{ fontWeight: '700' }}>
            {t('signup.phone')}
          </Txt>
          <View style={[styles.phone, { backgroundColor: colors.surfaceAlt }]}>
            <Txt variant="bodyStrong" style={{ flex: 1 }}>
              {user.phone.replace(/^\+251/, '+251 ')}
            </Txt>
            <Icon name="lock-closed" size={18} color={colors.textMuted} />
          </View>
          <Txt variant="small" tone="muted">
            {t('tgProfile.phoneFixed')}
          </Txt>
        </View>
      )}
      <PressableScale
        onPress={() => setAdult((v) => !v)}
        style={styles.check}
        scaleTo={0.98}
        hitSlop={6}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: adult }}
      >
        <View
          style={[styles.box, { borderColor: adult ? colors.primary : colors.border, backgroundColor: adult ? colors.primary : 'transparent' }]}
        >
          {adult && <Icon name="checkmark" size={16} color={colors.onPrimary} />}
        </View>
        <Txt variant="small" style={{ flex: 1 }}>
          {t('signup.age')}
        </Txt>
      </PressableScale>
      {busy === 'share' && <Txt tone="muted">{t('tgProfile.waiting')}</Txt>}
      {note && <Txt tone={note === 'tgProfile.pending' ? 'muted' : 'danger'}>{t(note)}</Txt>}
      {!user.phone && (
        <Button
          label={t('tgProfile.share')}
          icon="call"
          onPress={() => void submit(true)}
          loading={busy === 'share'}
          disabled={busy === 'save'}
        />
      )}
      <Button
        label={t(user.phone ? 'tgProfile.save' : 'tgProfile.saveOnly')}
        kind={user.phone ? 'primary' : 'secondary'}
        onPress={() => void submit(false)}
        loading={busy === 'save'}
        disabled={busy === 'share'}
      />
    </FadeInUp>
  );
}

const styles = StyleSheet.create({
  step: { gap: space.lg },
  phone: { flexDirection: 'row', alignItems: 'center', minHeight: 54, borderRadius: radius.md, paddingHorizontal: space.lg },
  check: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
});
