import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FadeInUp, PopIn } from '@/components/motion';
import { Button, Card, HeroCard, Icon, Screen, SectionHeader, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useFriends } from '@/hooks/useSocialData';
import { useT } from '@/i18n';
import { FRIENDS_MAX } from '@/lib/friends';
import { getApi, useIsLive, type Friend } from '@/services/api';
import { haptic } from '@/services/haptics';
import { appLink, copyText, shareMessage } from '@/services/share';
import { demoFriendAdds } from '@/services/api/local/friends';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** The player's friend code, the friends list, and the way to add one. The Friends league ranks these people. */
function Friends() {
  const live = useIsLive();
  const { colors } = useTheme();
  const { t } = useT();
  const { data, loading, failed, refresh } = useFriends();
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<Friend | null>(null);
  const [actionFailed, setActionFailed] = useState(false);

  if (!data) {
    return (
      <Screen>
        <TopBar title={t('friends.title')} />
        {failed ? (
          <Card style={{ alignItems: 'center', gap: space.md }}>
            <Icon name="cloud-offline-outline" size={32} color={colors.textMuted} />
            <Txt tone="muted" center>
              {t('friends.loadFailed')}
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

  const { code, friends } = data;
  const link = appLink('/friends/add', code);

  return (
    <Screen>
      <TopBar title={t('friends.title')} />

      <PopIn>
        <HeroCard color={modeColors.duel} align="center" pattern="rings">
          <View style={styles.heroIcon}>
            <Icon name="people" size={30} color={colors.onAccent} />
          </View>
          <Txt variant="title" tone="onAccent" center>
            {t('friends.hero')}
          </Txt>
          <Txt variant="small" tone="onAccent" center style={{ opacity: 0.9 }}>
            {t('friends.heroBody')}
          </Txt>
        </HeroCard>
      </PopIn>

      <FadeInUp index={1}>
        <Card>
          <Txt variant="heading">{t('friends.yourCode')}</Txt>
          <View style={[styles.code, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
            <Txt selectable variant="bodyStrong" style={{ fontFamily: 'monospace' }}>
              {code}
            </Txt>
          </View>
          <View style={{ gap: space.sm }}>
            <Button label={t('friends.share')} icon="share-social" onPress={() => shareMessage(t('friends.shareText', { link, code }))} />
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

      <FadeInUp index={2}>
        <Button label={t('friends.add')} kind="secondary" icon="person-add" onPress={() => router.push('/friends/add')} />
      </FadeInUp>

      <FadeInUp index={3}>
        <SectionHeader title={t('friends.listTitle', { n: friends.length, max: FRIENDS_MAX })} />
      </FadeInUp>
      {friends.length === 0 ? (
        <Card style={{ alignItems: 'center' }}>
          <Icon name="people-outline" size={32} color={colors.textMuted} />
          <Txt tone="muted" center>
            {t('friends.none')}
          </Txt>
        </Card>
      ) : (
        <Card style={{ gap: space.sm }}>
          {friends.map((f, i) => (
            <FadeInUp key={f.id} index={Math.min(4 + i, 10)}>
              <View style={styles.row}>
                <Avatar name={f.name} />
                <View style={{ flex: 1 }}>
                  <Txt variant="bodyStrong" numberOfLines={1}>
                    {f.name}
                  </Txt>
                  {f.city ? (
                    <Txt variant="small" tone="muted">
                      {f.city}
                    </Txt>
                  ) : null}
                </View>
                <Button small kind="ghost" icon="person-remove-outline" label={t('friends.remove')} onPress={() => setRemoving(f)} />
              </View>
            </FadeInUp>
          ))}
        </Card>
      )}

      {actionFailed && (
        <Txt variant="small" tone="danger" center>
          {t('league.actionFailed')}
        </Txt>
      )}

      {!live && (
        <>
          <View style={[styles.note, { backgroundColor: colors.goldSoft }]}>
            <Icon name="information-circle" color={colors.gold} />
            <Txt variant="small" style={{ flex: 1 }}>
              {t('friends.demoNote')}
            </Txt>
          </View>
          <Button
            small
            kind="ghost"
            icon="person-add"
            label={t('demo.friendAdds')}
            onPress={() => {
              if (demoFriendAdds()) haptic.success();
            }}
          />
        </>
      )}

      <ConfirmDialog
        visible={!!removing}
        title={t('friends.removeTitle', { name: removing?.name ?? '' })}
        body={t('friends.removeBody')}
        confirmLabel={t('friends.removeConfirm')}
        cancelLabel={t('common.cancel')}
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const target = removing;
          setRemoving(null);
          if (!target) return;
          setActionFailed(false);
          try {
            await getApi().friends.remove(target.id);
          } catch {
            setActionFailed(true);
          }
        }}
      />
    </Screen>
  );
}

export default requireSignIn(Friends);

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
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  note: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start', padding: space.md, borderRadius: radius.md },
});
