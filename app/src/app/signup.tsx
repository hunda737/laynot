import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { FadeInUp, PressableScale, Shake } from '@/components/motion';
import { TelegramProfileStep } from '@/components/TelegramProfileStep';
import { Button, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import { haptic } from '@/services/haptics';
import { useWantsLive } from '@/services/api';
import { requestOtp, updateMe, verifyOtp } from '@/services/api/auth';
import { ApiError } from '@/services/api/contracts';
import { isTelegram, telegramDisplayName } from '@/services/telegram';
import { useGame } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';
import { radius, space, type as typeScale } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const DEMO_CODE = '1234';
// Ethio telecom numbers start with 9, Safaricom Ethiopia with 7.
const PHONE_RE = /^[79]\d{8}$/;

type FieldId = 'name' | 'phone' | 'code';

export default function Signup() {
  const live = useWantsLive();
  // A Telegram player already has an account: complete that one instead of signing in to another.
  return live && isTelegram() ? <TelegramProfileStep /> : <PhoneSignup />;
}

function PhoneSignup() {
  const { colors } = useTheme();
  const { t } = useT();
  const signUp = useGame((s) => s.signUp);
  const setDataSource = useGame((s) => s.setDataSource);
  const live = useWantsLive();
  const acceptSession = useSession((s) => s.accept);
  const codeLength = live ? 6 : 4;

  const [step, setStep] = useState<'details' | 'code'>('details');
  // Inside Telegram, start from the player's Telegram name.
  const [name, setName] = useState(() => telegramDisplayName());
  const [phone, setPhone] = useState('');
  const [adult, setAdult] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Which box the error belongs to, and how many times each has been refused (each refusal shakes it).
  const [bad, setBad] = useState<FieldId | null>(null);
  const [refused, setRefused] = useState<Record<FieldId, number>>({ name: 0, phone: 0, code: 0 });

  const close = () => (router.canGoBack() ? router.back() : router.replace('/home'));

  const refuse = (field: FieldId, message: string) => {
    setBad(field);
    setRefused((r) => ({ ...r, [field]: r[field] + 1 }));
    setError(message);
  };

  const sendCode = () => {
    if (name.trim().length < 2) return refuse('name', t('signup.invalidName'));
    if (!PHONE_RE.test(phone)) return refuse('phone', t('signup.invalidPhone'));
    setError(null);
    setBad(null);
    setSending(true);
    if (live) {
      requestOtp(phone)
        .then(() => setStep('code'))
        .catch((e) => refuse('phone', apiMessage(e, 'signup.sendFailed')))
        .finally(() => setSending(false));
      return;
    }
    // Pretend to call an SMS service.
    setTimeout(() => {
      setSending(false);
      setStep('code');
    }, 700);
  };

  /** A friendly line for a failed call: too many tries, no connection, or a general failure. */
  const apiMessage = (e: unknown, fallback: 'signup.sendFailed' | 'signup.liveWrongCode'): string => {
    if (e instanceof ApiError) {
      if (e.code === 'rate_limited') return t('signup.rateLimited');
      if (e.status === 0) return t('signup.serverDown');
      if (e.code === 'phone_invalid') return t('signup.invalidPhone');
    }
    return t(fallback);
  };

  const verifyLive = async () => {
    setSending(true);
    try {
      const session = await verifyOtp(phone, code);
      const clean = name.trim();
      // A brand-new account takes the name and age box from this form. An existing one keeps its own.
      let user = session.user;
      if (session.isNew || !user.displayName) user = await updateMe({ displayName: clean, ...(adult ? { adult: true } : {}) });
      else if (adult && !user.adult) user = await updateMe({ adult: true });
      acceptSession({ ...session, user });
      haptic.success();
      signUp({ name: user.displayName || clean, phone, adult: adult || user.adult });
      close();
    } catch (e) {
      haptic.error();
      refuse('code', apiMessage(e, 'signup.liveWrongCode'));
    } finally {
      setSending(false);
    }
  };

  const verify = () => {
    if (live) {
      void verifyLive();
      return;
    }
    if (code !== DEMO_CODE) {
      haptic.error();
      return refuse('code', t('signup.wrongCode'));
    }
    haptic.success();
    signUp({ name: name.trim(), phone, adult });
    close();
  };

  const inputStyle = (field: FieldId) => [
    styles.input,
    typeScale.bodyStrong,
    { color: colors.text, backgroundColor: colors.surface, borderColor: bad === field ? colors.danger : colors.border },
  ];

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar
        title={step === 'details' ? t('signup.title') : t('signup.codeTitle')}
        onLeft={step === 'code' ? () => setStep('details') : close}
      />

      {step === 'details' ? (
        <FadeInUp key="details" style={styles.step}>
          <Txt tone="muted">{t('signup.body')}</Txt>
          <View style={{ gap: space.sm }}>
            <Txt variant="small" style={{ fontWeight: '700' }}>
              {t('signup.name')}
            </Txt>
            <Shake trigger={refused.name}>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={t('signup.namePlaceholder')}
                placeholderTextColor={colors.textMuted}
                style={inputStyle('name')}
                autoCapitalize="words"
                maxLength={24}
              />
            </Shake>
          </View>
          <View style={{ gap: space.sm }}>
            <Txt variant="small" style={{ fontWeight: '700' }}>
              {t('signup.phone')}
            </Txt>
            <Shake trigger={refused.phone} style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={[styles.prefix, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
                <Txt variant="bodyStrong">🇪🇹 +251</Txt>
              </View>
              <TextInput
                value={phone}
                onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 9))}
                placeholder="9XXXXXXXX"
                placeholderTextColor={colors.textMuted}
                keyboardType="phone-pad"
                style={[inputStyle('phone'), { flex: 1 }]}
              />
            </Shake>
            <Txt variant="small" tone="muted">
              {t('signup.phoneHint')}
            </Txt>
          </View>
          <PressableScale
            onPress={() => setAdult((v) => !v)}
            style={styles.check}
            scaleTo={0.98}
            hitSlop={6}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: adult }}
          >
            <View
              style={[
                styles.box,
                { borderColor: adult ? colors.primary : colors.border, backgroundColor: adult ? colors.primary : 'transparent' },
              ]}
            >
              {adult && <Icon name="checkmark" size={16} color={colors.onPrimary} />}
            </View>
            <Txt variant="small" style={{ flex: 1 }}>
              {t('signup.age')}
            </Txt>
          </PressableScale>
          {error && <Txt tone="danger">{error}</Txt>}
          <Button label={t('signup.sendCode')} onPress={sendCode} loading={sending} />
          {live && (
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
      ) : (
        <FadeInUp key="code" style={styles.step}>
          <Txt tone="muted">{t(live ? 'signup.liveCodeBody' : 'signup.codeBody', { phone: `+251 ${phone}` })}</Txt>
          <Shake trigger={refused.code}>
            <TextInput
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, codeLength))}
              keyboardType="number-pad"
              placeholder="••••"
              placeholderTextColor={colors.textMuted}
              style={[inputStyle('code'), styles.code]}
              autoFocus
            />
          </Shake>
          {!live && (
            <View style={[styles.demoNote, { backgroundColor: colors.surfaceAlt }]}>
              <Icon name="information-circle" color={colors.textMuted} />
              <Txt variant="small" style={{ fontWeight: '700', flex: 1 }}>
                {t('signup.demoCode')}
              </Txt>
            </View>
          )}
          {error && <Txt tone="danger">{error}</Txt>}
          <Button label={t('signup.verify')} onPress={verify} loading={sending} disabled={code.length < codeLength} />
        </FadeInUp>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  step: { gap: space.lg },
  input: { minHeight: 54, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: space.lg },
  prefix: { borderRadius: radius.md, borderWidth: 1, paddingHorizontal: space.md, justifyContent: 'center' },
  check: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  code: { fontSize: 28, letterSpacing: 12, textAlign: 'center' },
  demoNote: { flexDirection: 'row', gap: space.sm, alignItems: 'center', padding: space.md, borderRadius: radius.md },
});
