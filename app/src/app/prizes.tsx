import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { FadeInUp, PopIn, useCountUp } from '@/components/motion';
import { Badge, Button, Card, HeroCard, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { CASH_PRIZES } from '@/data/prizes';
import { usePrizes } from '@/hooks/usePrizes';
import { useNeedsTelegram, useProfileGaps } from '@/hooks/useProfile';
import { useNow } from '@/hooks/useNow';
import { formatBirr, formatSpan, useT, type StringKey } from '@/i18n';
import { msUntilWeekEnd } from '@/lib/clock';
import { MIN_DAYS_FOR_PRIZE } from '@/lib/leaderboard';
import { ApiError, type MyPrize } from '@/services/api/contracts';
import { claimPrize } from '@/services/api/core';
import { useReducedMotion } from '@/theme/motion';
import { fixed, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const PLACES: StringKey[] = ['prizes.p1', 'prizes.p2', 'prizes.p3'];

export default function Prizes() {
  return CASH_PRIZES ? <CashPrizes /> : <NoPrizes />;
}

function NoPrizes() {
  const { t } = useT();
  return (
    <Screen>
      <TopBar title={t('prizes.title')} />
      <FadeInUp>
        <Card>
          <Txt variant="heading">{t('prizes.noneTitle')}</Txt>
          <Txt tone="muted">{t('prizes.noneBody')}</Txt>
          <Button label={t('prizes.noneCta')} kind="secondary" onPress={() => router.push('/ranks')} />
        </Card>
      </FadeInUp>
    </Screen>
  );
}

function CashPrizes() {
  const { colors } = useTheme();
  const { t, lang } = useT();
  const now = useNow(30_000);
  const gaps = useProfileGaps();
  const needsTelegram = useNeedsTelegram();
  const incomplete = gaps.phone || gaps.adult;
  const { sponsor, amounts, eligibility: elig, minDays, winners, claimable, reload } = usePrizes();

  const checks: [boolean, string][] = [
    [elig.signedUp, t('prizes.eligSignup')],
    [elig.adult, t('prizes.eligAdult')],
    [elig.enoughDays, t('prizes.eligDays', { min: minDays ?? MIN_DAYS_FOR_PRIZE, n: elig.daysPlayed })],
  ];

  return (
    <Screen>
      <TopBar title={t('prizes.title')} />

      <PopIn>
        <HeroCard color={sponsor.color} align="center" pattern="rings">
          <View style={[styles.logo, { backgroundColor: fixed.white }]}>
            <Icon name={sponsor.icon} size={30} color={sponsor.color} />
          </View>
          <Txt variant="small" tone="onAccent" center style={{ fontWeight: '700' }}>
            {t('prizes.fundedBy', { name: sponsor.name })}
          </Txt>
          <View style={styles.amounts}>
            {amounts.map((amount, i) => (
              <PopIn key={i} index={i} delay={160} style={{ flex: 1 }}>
                <View style={[styles.amount, { backgroundColor: fixed.white }, i === 0 && { transform: [{ scale: 1.08 }] }]}>
                  <Txt variant="tiny" style={{ color: sponsor.color }}>
                    {t(PLACES[i])}
                  </Txt>
                  <PrizeAmount amount={amount} />
                  <Txt variant="tiny" style={{ color: fixed.inkMuted }}>
                    {lang === 'am' ? 'ብር' : 'BIRR'}
                  </Txt>
                </View>
              </PopIn>
            ))}
          </View>
          <Txt variant="small" tone="onAccent" center style={{ opacity: 0.9 }}>
            {t('prizes.endsIn', { time: formatSpan(lang, msUntilWeekEnd(now)) })}
          </Txt>
        </HeroCard>
      </PopIn>

      <FadeInUp index={1}>
        <Card>
          <Txt variant="heading">{t('prizes.howTitle')}</Txt>
          {(['prizes.how1', 'prizes.how2', 'prizes.how3'] as StringKey[]).map((k, i) => (
            <View key={k} style={styles.step}>
              <View style={[styles.num, { backgroundColor: colors.primarySoft }]}>
                <Txt variant="small" tone="primary" style={{ fontWeight: '800' }}>
                  {i + 1}
                </Txt>
              </View>
              <Txt style={{ flex: 1 }}>{t(k)}</Txt>
            </View>
          ))}
        </Card>
      </FadeInUp>

      {claimable.map((p) => (
        <ClaimCard key={p.id} prize={p} onClaimed={reload} />
      ))}

      <FadeInUp index={2}>
        <Card style={{ borderColor: elig.eligible ? colors.success : colors.border }}>
          <View style={styles.step}>
            <Txt variant="heading" style={{ flex: 1 }}>
              {t('prizes.eligTitle')}
            </Txt>
            <View>
              <Badge
                label={elig.eligible ? t('prizes.eligible') : t('prizes.notEligible')}
                bg={elig.eligible ? colors.successSoft : colors.surfaceAlt}
                fg={elig.eligible ? colors.success : colors.textMuted}
              />
            </View>
          </View>
          {checks.map(([ok, label]) => (
            <View key={label} style={styles.step}>
              <Icon name={ok ? 'checkmark-circle' : 'ellipse-outline'} color={ok ? colors.success : colors.textMuted} />
              <Txt style={{ flex: 1 }} tone={ok ? 'text' : 'muted'}>
                {label}
              </Txt>
            </View>
          ))}
          {(!elig.signedUp || incomplete) && <Button label={t(incomplete ? 'tgProfile.title' : needsTelegram ? 'openTg.cta' : 'result.signupCta')} onPress={() => router.push('/signup')} />}
        </Card>
      </FadeInUp>

      <FadeInUp index={3}>
        <Card>
          <Txt variant="heading">{t('prizes.lastWeek')}</Txt>
          {winners.map((w, i) => (
            <View key={w.key} style={styles.step}>
              <Avatar name={w.name} color={w.isYou ? colors.primaryStrong : undefined} />
              <View style={{ flex: 1 }}>
                <Txt variant="bodyStrong">
                  {t(PLACES[i])} · {w.name}
                </Txt>
                <Txt variant="small" tone="muted">
                  {w.score} · {formatBirr(lang, w.amount)}
                </Txt>
              </View>
              <View>
                <Badge
                  label={w.paid ? t('prizes.paid') : t('prizes.inReview')}
                  bg={w.paid ? colors.successSoft : colors.goldSoft}
                  fg={w.paid ? colors.success : colors.gold}
                />
              </View>
            </View>
          ))}
        </Card>
      </FadeInUp>

      <FadeInUp index={4}>
        <Card>
          <Txt variant="heading">{t('prizes.rulesTitle')}</Txt>
          {(['prizes.r1', 'prizes.r2', 'prizes.r3', 'prizes.r4', 'prizes.r5', 'prizes.r6'] as StringKey[]).map((k) => (
            <View key={k} style={[styles.step, { alignItems: 'flex-start' }]}>
              <Txt tone="muted">•</Txt>
              <Txt variant="small" style={{ flex: 1, lineHeight: 19 }}>
                {t(k)}
              </Txt>
            </View>
          ))}
        </Card>
      </FadeInUp>
    </Screen>
  );
}

/** A won prize that still needs a payout number. Prize money is paid by hand to the number given here. */
function ClaimCard({ prize, onClaimed }: { prize: MyPrize; onClaimed: () => void }) {
  const { colors } = useTheme();
  const { t, lang } = useT();
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    setBusy(true);
    setError(null);
    claimPrize(prize.id, `+251${phone}`)
      .then(onClaimed)
      .catch((e) => setError(e instanceof ApiError && e.code === 'phone_invalid' ? t('signup.invalidPhone') : t('live.answerFailed')))
      .finally(() => setBusy(false));
  };
  return (
    <Card style={{ borderColor: colors.gold }}>
      <Txt variant="heading">{t('prizes.claimTitle', { amount: formatBirr(lang, prize.amount) })}</Txt>
      <Txt tone="muted">{t('prizes.claimBody')}</Txt>
      <TextInput
        value={phone}
        onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 9))}
        placeholder="9XXXXXXXX"
        placeholderTextColor={colors.textMuted}
        keyboardType="phone-pad"
        style={[styles.input, { color: colors.text, backgroundColor: colors.surface, borderColor: colors.border }]}
      />
      {error && <Txt tone="danger">{error}</Txt>}
      <Button label={t('prizes.claimSend')} onPress={send} loading={busy} disabled={phone.length < 9} />
    </Card>
  );
}

/** A prize amount on its white tile. Counts up from zero the first time it shows. */
function PrizeAmount({ amount }: { amount: number }) {
  const reduced = useReducedMotion();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const shown = useCountUp(armed || reduced ? amount : 0);
  return (
    <Txt variant="heading" numberOfLines={1} adjustsFontSizeToFit style={{ color: fixed.ink, fontVariant: ['tabular-nums'] }}>
      {shown.toLocaleString('en-US')}
    </Txt>
  );
}

const styles = StyleSheet.create({
  logo: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  amounts: { flexDirection: 'row', gap: space.sm, alignSelf: 'stretch', marginVertical: space.sm },
  amount: { borderRadius: radius.md, paddingVertical: space.md, alignItems: 'center', gap: 2 },
  step: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  input: { minHeight: 50, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: space.lg, fontSize: 18 },
  num: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
