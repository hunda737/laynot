import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { FadeInUp, PopIn } from '@/components/motion';
import { Button, Card, HeroCard, Icon, Screen, SectionHeader, StatTile, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useReferrals } from '@/hooks/useReferrals';
import { useT, type StringKey } from '@/i18n';
import { haptic } from '@/services/haptics';
import { appLink, copyText, shareMessage } from '@/services/share';
import { useIsLive, type ReferralStatus } from '@/services/api';
import { useSocial } from '@/store/useSocialStore';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function Invite() {
  const live = useIsLive();
  const { colors } = useTheme();
  const { t } = useT();
  const { summary, config, loading, failed, refresh } = useReferrals();
  const rewarded = useSocial((s) => s.refereeRewarded);
  const [copied, setCopied] = useState(false);

  const code = summary?.code ?? '';
  const referrerCoins = config?.referrerCoins ?? 0;
  const link = code ? appLink('/invite/join', code) : '';

  return (
    <Screen>
      <TopBar title={t('invite.title')} />

      {failed && !summary ? (
        <Card style={{ alignItems: 'center', gap: space.md }}>
          <Icon name="cloud-offline-outline" size={32} color={colors.textMuted} />
          <Txt tone="muted" center>
            {t('invite.failed')}
          </Txt>
          <Button small label={t('invite.retry')} kind="secondary" onPress={refresh} />
        </Card>
      ) : loading && !summary ? (
        <Txt tone="muted" center>
          …
        </Txt>
      ) : summary && config ? (
        <>
          <PopIn>
            <HeroCard color={colors.primary} align="center" pattern="rings">
              <View style={styles.heroIcon}>
                <Icon name="gift" size={30} color={colors.onAccent} />
              </View>
              <Txt variant="title" tone="onAccent" center>
                {t('invite.hero', { n: referrerCoins })}
              </Txt>
              <Txt variant="small" tone="onAccent" center style={{ opacity: 0.9 }}>
                {t('invite.heroBody', { m: config.refereeCoins })}
              </Txt>
            </HeroCard>
          </PopIn>

          {!config.enabled && (
            <Notice icon="information-circle" bg={colors.goldSoft} fg={colors.gold} text={t('invite.off')} />
          )}

          {summary.referredBy && (
            <Notice
              icon="heart"
              bg={colors.successSoft}
              fg={colors.success}
              text={t(rewarded ? 'invite.referredBy' : 'invite.referredByWaiting', { n: config.refereeCoins })}
            />
          )}

          <FadeInUp index={1}>
            <Card>
              <Txt variant="heading">{t('invite.yourCode')}</Txt>
              <View style={[styles.code, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
                <Txt selectable variant="bodyStrong" style={{ fontFamily: 'monospace' }}>
                  {code}
                </Txt>
              </View>
              <View style={{ gap: space.sm }}>
                <Button
                  label={t('invite.share')}
                  icon="share-social"
                  disabled={!config.enabled}
                  onPress={() => shareMessage(t('invite.shareText', { link, code }))}
                />
                <Button
                  label={copied ? t('invite.copied') : t('invite.copy')}
                  kind="secondary"
                  icon={copied ? 'checkmark' : 'copy-outline'}
                  onPress={async () => {
                    if (await copyText(code)) {
                      haptic.tap();
                      setCopied(true);
                    }
                  }}
                />
              </View>
            </Card>
          </FadeInUp>

          <FadeInUp index={2} style={styles.stats}>
            <StatTile icon="person-add" iconColor={colors.primary} iconBg={colors.primarySoft} value={String(summary.invited)} label={t('invite.invited')} />
            <StatTile icon="checkmark-circle" iconColor={colors.success} iconBg={colors.successSoft} value={String(summary.qualified)} label={t('invite.qualified')} />
            <StatTile icon="ellipse" iconColor={colors.gold} iconBg={colors.goldSoft} value={String(summary.coinsEarned)} label={t('invite.earned')} />
          </FadeInUp>

          <FadeInUp index={3}>
            <Txt variant="small" tone="muted" center>
              {summary.leftTotal === 0 ? t('invite.capped') : t('invite.left', { today: summary.leftToday, total: summary.leftTotal })}
            </Txt>
          </FadeInUp>

          <FadeInUp index={4}>
            <SectionHeader title={t('invite.friends')} />
          </FadeInUp>
          {summary.invitees.length === 0 ? (
            <Card style={{ alignItems: 'center' }}>
              <Icon name="people-outline" size={32} color={colors.textMuted} />
              <Txt tone="muted" center>
                {t('invite.none')}
              </Txt>
            </Card>
          ) : (
            <Card style={{ gap: space.sm }}>
              {summary.invitees.map((i, n) => (
                <FadeInUp key={i.id} index={Math.min(5 + n, 10)}>
                  <View style={styles.member}>
                    <Avatar name={i.name} />
                    <View style={{ flex: 1 }}>
                      <Txt variant="bodyStrong" numberOfLines={1}>
                        {i.name}
                      </Txt>
                      <Txt variant="small" tone="muted">
                        {t(`invite.status.${i.status}` as StringKey, { n: referrerCoins })}
                      </Txt>
                    </View>
                    <StatusIcon status={i.status} />
                  </View>
                </FadeInUp>
              ))}
            </Card>
          )}

          {!live && <Notice icon="information-circle" bg={colors.goldSoft} fg={colors.gold} text={t('invite.demoNote')} />}
        </>
      ) : null}
    </Screen>
  );
}

export default requireSignIn(Invite);

function StatusIcon({ status }: { status: ReferralStatus }) {
  const { colors } = useTheme();
  if (status === 'rewarded') return <Icon name="checkmark-circle" size={20} color={colors.success} />;
  if (status === 'qualified') return <Icon name="pause-circle" size={20} color={colors.gold} />;
  return <Icon name="time-outline" size={20} color={colors.textMuted} />;
}

function Notice({ icon, bg, fg, text }: { icon: 'information-circle' | 'heart'; bg: string; fg: string; text: string }) {
  return (
    <View style={[styles.note, { backgroundColor: bg }]}>
      <Icon name={icon} color={fg} />
      <Txt variant="small" style={{ flex: 1 }}>
        {text}
      </Txt>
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
  code: { padding: space.md, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed' },
  stats: { flexDirection: 'row', gap: space.md },
  member: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  note: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', padding: space.md, borderRadius: radius.md },
});
