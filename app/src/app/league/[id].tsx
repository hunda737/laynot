import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FadeInUp, PopIn } from '@/components/motion';
import { Button, Card, HeroCard, Icon, Screen, SectionHeader, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useLeagueDetail } from '@/hooks/useSocialData';
import { formatDay, useT } from '@/i18n';
import { dayKey } from '@/lib/clock';
import { FRIENDS_LEAGUE_ID } from '@/lib/league';
import { getApi, useIsLive, type LeagueMember } from '@/services/api';
import { haptic } from '@/services/haptics';
import { appLink, copyText, shareMessage } from '@/services/share';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function LeaguePage() {
  const live = useIsLive();
  const { colors } = useTheme();
  const { t, lang } = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, loading, failed, refresh } = useLeagueDetail(id);
  const [copied, setCopied] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [removing, setRemoving] = useState<LeagueMember | null>(null);
  const [actionFailed, setActionFailed] = useState(false);

  // The Friends league is managed from the Friends screen.
  if (id === FRIENDS_LEAGUE_ID) return <Redirect href="/friends" />;
  if (data && 'missing' in data) return <Redirect href="/ranks" />;

  if (!data) {
    return (
      <Screen>
        <TopBar title={t('league.membersTitle')} />
        {failed ? (
          <Card style={{ alignItems: 'center', gap: space.md }}>
            <Icon name="cloud-offline-outline" size={32} color={colors.textMuted} />
            <Txt tone="muted" center>
              {t('league.loadFailed')}
            </Txt>
            <Button small label={t('invite.retry')} kind="secondary" onPress={refresh} />
          </Card>
        ) : (
          loading && (
            <Txt tone="muted" center>
              …
            </Txt>
          )
        )}
      </Screen>
    );
  }

  const { league, members } = data;
  const link = appLink('/league/join', league.invite);
  const seeBoard = () => router.dismissTo({ pathname: '/ranks', params: { league: league.id } });

  const run = async (action: () => Promise<void>) => {
    setActionFailed(false);
    try {
      await action();
      return true;
    } catch {
      setActionFailed(true);
      return false;
    }
  };

  return (
    <Screen>
      <TopBar title={league.name} />

      <PopIn>
        <HeroCard color={modeColors.duel} align="center" pattern="rings">
          <View style={styles.heroIcon}>
            <Icon name="shield" size={30} color={colors.onAccent} />
          </View>
          <Txt variant="title" tone="onAccent" center>
            {league.name}
          </Txt>
          <Txt variant="small" tone="onAccent" center style={{ opacity: 0.9 }}>
            {[
              t('league.members', { n: league.memberCount }),
              league.owner ? t('league.yours') : t('league.joinedOn', { date: formatDay(lang, dayKey(league.joinedAt)) }),
            ].join(' · ')}
          </Txt>
        </HeroCard>
      </PopIn>

      <FadeInUp index={1}>
        <Card>
          <Txt variant="heading">{t('league.inviteTitle')}</Txt>
          <Txt variant="small" tone="muted">
            {t('league.inviteBody')}
          </Txt>
          <View style={[styles.code, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
            <Txt selectable variant="bodyStrong" style={{ fontFamily: 'monospace' }}>
              {league.invite}
            </Txt>
          </View>
          <View style={{ gap: space.sm }}>
            <Button
              label={t('league.share')}
              icon="share-social"
              onPress={() => shareMessage(t('league.shareText', { name: league.name, link, code: league.invite }))}
            />
            <Button
              label={copied ? t('league.copied') : t('league.copy')}
              kind="secondary"
              icon={copied ? 'checkmark' : 'copy-outline'}
              onPress={async () => {
                if (await copyText(league.invite)) {
                  haptic.tap();
                  setCopied(true);
                }
              }}
            />
          </View>
        </Card>
      </FadeInUp>

      <FadeInUp index={2}>
        <Button label={t('league.seeBoard')} kind="secondary" icon="podium" onPress={seeBoard} />
      </FadeInUp>

      <FadeInUp index={3}>
        <SectionHeader title={t('league.membersTitle')} />
      </FadeInUp>
      <Card style={{ gap: space.sm }}>
        {members.map((m, i) => (
          <FadeInUp key={m.id} index={Math.min(4 + i, 10)}>
            <View style={styles.member}>
              <Avatar name={m.name} color={m.you ? colors.primaryStrong : undefined} />
              <View style={{ flex: 1 }}>
                <Txt variant="bodyStrong" numberOfLines={1}>
                  {m.you ? t('ranks.you') : m.name}
                </Txt>
                <Txt variant="small" tone="muted">
                  {m.you ? (m.owner ? t('league.ownerTag') : t('ranks.you')) : m.city}
                </Txt>
              </View>
              {league.owner && !m.you && (
                <Button small kind="ghost" icon="person-remove-outline" label={t('league.removeMember')} onPress={() => setRemoving(m)} />
              )}
            </View>
          </FadeInUp>
        ))}
      </Card>

      {!live && (
        <View style={[styles.note, { backgroundColor: colors.goldSoft }]}>
          <Icon name="information-circle" color={colors.gold} />
          <Txt variant="small" style={{ flex: 1 }}>
            {t('league.demoNote')}
          </Txt>
        </View>
      )}

      {actionFailed && (
        <Txt variant="small" tone="danger" center>
          {t('league.actionFailed')}
        </Txt>
      )}

      <Button label={t('league.leave')} kind="ghost" icon="exit-outline" onPress={() => setConfirmLeave(true)} />

      <ConfirmDialog
        visible={confirmLeave}
        title={t('league.leaveTitle', { name: league.name })}
        body={t('league.leaveBody')}
        confirmLabel={t('league.leaveConfirm')}
        cancelLabel={t('common.cancel')}
        destructive
        onCancel={() => setConfirmLeave(false)}
        onConfirm={async () => {
          setConfirmLeave(false);
          if (await run(() => getApi().leagues.leave(league.id))) router.dismissTo('/ranks');
        }}
      />
      <ConfirmDialog
        visible={!!removing}
        title={t('league.removeTitle', { name: removing?.name ?? '' })}
        body={t('league.removeBody')}
        confirmLabel={t('league.removeConfirm')}
        cancelLabel={t('common.cancel')}
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const target = removing;
          setRemoving(null);
          if (target) await run(() => getApi().leagues.removeMember(league.id, target.id));
        }}
      />
    </Screen>
  );
}

export default requireSignIn(LeaguePage);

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
  member: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  note: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', padding: space.md, borderRadius: radius.md },
});
