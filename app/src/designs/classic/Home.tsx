import { router } from 'expo-router';
import { useState } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { AdBanner } from '@/components/AdBanner';
import { Avatar } from '@/components/Avatar';
import { FadeInUp, PressableScale } from '@/components/motion';
import { CoinChip, Hearts } from '@/components/status';
import { Badge, Button, Card, HeroCard, Icon, IconButton, ProgressBar, Screen, SectionHeader, Txt } from '@/components/ui';
import { WeekStreak } from '@/components/WeekStreak';
import { FEATURED, useHomeData } from '@/hooks/useHomeData';
import { useRoundSize } from '@/hooks/useRoundSize';
import { useNeedsTelegram, useProfileGaps } from '@/hooks/useProfile';
import { useT } from '@/i18n';
import { dailyNumber, formatCountdown, msUntilNextDay } from '@/lib/clock';
import { DAILY_COUNT } from '@/lib/daily';
import { useSections } from '@/store/useSectionsStore';
import { modeColors, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { CategoryTile } from './CategoryTile';
import { GamesPreview } from './GamesPreview';

export function ClassicHome() {
  const { colors } = useTheme();
  const { t, L } = useT();
  const [scrollY] = useState(() => new Animated.Value(0));
  // The big numbers scale with the screen width: smaller on narrow phones, full size on wide screens.
  const { width } = useWindowDimensions();
  const pointsSize = Math.min(44, Math.max(28, Math.round(width * 0.09)));
  const scoreSize = Math.min(40, Math.max(26, Math.round(width * 0.082)));
  const { now, today, profile, record, shownPoints, days, atRisk, streakShown, answered, topicStats, playableCategories, streetResults, games, yourTurn, topic } =
    useHomeData();
  const roundSize = useRoundSize();
  const shown = useSections();
  const needsPhone = useProfileGaps().phone;
  const needsTelegram = useNeedsTelegram();

  return (
    <Screen tabBarInset scrollY={scrollY}>
      <FadeInUp index={0} style={styles.top}>
        <Pressable
          style={styles.who}
          onPress={() => router.push(profile && !needsPhone ? '/profile' : '/signup')}
          accessibilityRole="button"
        >
          <Avatar name={profile?.name} size={44} />
          <View style={{ flex: 1 }}>
            <Txt variant="title" numberOfLines={1}>
              {profile ? profile.name : t('profile.guest')}
            </Txt>
            {(!profile || needsPhone) && (
              <Txt variant="small" tone="primary" style={{ fontWeight: '700' }}>
                {t(needsPhone ? 'tgProfile.start' : needsTelegram ? 'openTg.cta' : 'home.signUp')}
              </Txt>
            )}
          </View>
        </Pressable>
        <CoinChip />
        <IconButton icon="settings-outline" label={t('settings.title')} onPress={() => router.push('/settings')} />
      </FadeInUp>

      {shown.daily && (
        <FadeInUp index={1}>
          <HeroCard color={colors.primaryStrong} scrollY={scrollY} watermark={record ? 'trophy' : undefined}>
            <View style={styles.heroLabel}>
              <Icon name="calendar" size={14} color={colors.onAccent} />
              <Txt variant="tiny" tone="onAccent">
                {t('result.title', { n: dailyNumber(today) }).toUpperCase()}
              </Txt>
            </View>
            {record ? (
              <>
                <Txt variant="small" tone="onAccent" style={{ opacity: 0.9 }}>
                  {t('home.dailyPlayed')}
                </Txt>
                <Txt
                  variant="number"
                  tone="onAccent"
                  style={{ fontSize: scoreSize, lineHeight: Math.round(scoreSize * 1.1), fontVariant: ['tabular-nums'] }}
                >
                  {record.score}{' '}
                  <Txt variant="heading" tone="onAccent">
                    {t('common.pts')}
                  </Txt>
                </Txt>
                <Txt variant="small" tone="onAccent" style={{ opacity: 0.9 }}>
                  {t('home.dailyNext', { time: formatCountdown(msUntilNextDay(now)) })}
                </Txt>
                <Button label={t('home.dailySee')} kind="ink" onPress={() => router.push('/daily/result')} style={styles.heroCta} />
              </>
            ) : (
              <>
                <Txt variant="title" tone="onAccent">
                  {t('home.dailyHeadline')}
                </Txt>
                <View style={styles.progress}>
                  <ProgressBar
                    value={answered}
                    max={DAILY_COUNT}
                    color={colors.onAccent}
                    trackColor="rgba(255,255,255,0.28)"
                    style={{ flex: 1 }}
                  />
                  <Txt variant="small" tone="onAccent" style={{ fontWeight: '800', fontVariant: ['tabular-nums'] }}>
                    {answered}/{DAILY_COUNT}
                  </Txt>
                </View>
                <Button
                  label={answered > 0 ? t('home.dailyResume') : t('home.dailyCta')}
                  kind="ink"
                  icon="play"
                  onPress={() => router.push('/daily/play')}
                  style={styles.heroCta}
                />
              </>
            )}
          </HeroCard>
        </FadeInUp>
      )}

      {shown.ads && (
        <FadeInUp index={2}>
          <AdBanner placement="home" />
        </FadeInUp>
      )}

      <FadeInUp index={3}>
        <Card style={{ gap: space.lg }}>
          <View style={styles.stats}>
            <PressableScale style={{ flex: 1 }} disabled={!shown.leaderboard} onPress={() => router.push('/ranks')} accessibilityRole="button">
              <Txt variant="tiny" tone="muted">
                {t('home.points').toUpperCase()}
              </Txt>
              <Txt
                variant="display"
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{ fontSize: pointsSize, lineHeight: Math.round(pointsSize * 1.1), fontVariant: ['tabular-nums'] }}
              >
                {shownPoints.toLocaleString('en-US')}
              </Txt>
            </PressableScale>
            {shown.categories && (
              <View style={styles.lives}>
                <Txt variant="tiny" tone="muted">
                  {t('home.lives').toUpperCase()}
                </Txt>
                <Hearts size="lg" onPress={topic.lives > 0 ? () => router.push('/topics') : topic.showSheet} />
              </View>
            )}
          </View>
          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />
          <WeekStreak days={days} streak={streakShown} atRisk={atRisk} />
        </Card>
      </FadeInUp>

      {shown.categories && (
        <FadeInUp index={4} style={{ gap: space.md }}>
          <SectionHeader title={t('home.categories')} actionLabel={t('common.seeAll')} onAction={() => router.push('/topics')} />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.bleed}
            contentContainerStyle={styles.tiles}
          >
            {playableCategories.map((c) => {
              const best = topicStats[c.id]?.best;
              return (
                <CategoryTile
                  key={c.id}
                  id={c.id}
                  caption={best !== undefined ? t('topics.best', { n: best, total: roundSize }) : t('home.catCount', { n: c.questions })}
                  onPress={() => topic.open(c.id)}
                />
              );
            })}
          </ScrollView>
        </FadeInUp>
      )}

      {shown.games && (
        <FadeInUp index={5}>
          <GamesPreview today={games[today]} />
        </FadeInUp>
      )}

      {(shown.duels || shown.live) && (
        <FadeInUp index={6} style={{ gap: space.md }}>
          <SectionHeader title={t('home.friendsTitle')} />
          <View style={styles.pair}>
            {shown.duels && (
              <HeroCard color={modeColors.duel} pattern="rings" onPress={() => router.push('/duels')} style={styles.mode}>
                <View style={styles.modeTop}>
                  <Icon name="flash" size={26} color={colors.onAccent} />
                  {yourTurn > 0 && <Badge label={t('duel.yourTurnCount', { n: yourTurn })} bg={colors.onAccent} fg={modeColors.duel} />}
                </View>
                <Txt variant="heading" tone="onAccent">
                  {t('duel.title')}
                </Txt>
                <Txt variant="small" tone="onAccent" numberOfLines={3} style={{ opacity: 0.88 }}>
                  {t('duel.home')}
                </Txt>
              </HeroCard>
            )}
            {shown.live && (
              <HeroCard color={modeColors.live} pattern="rings" onPress={() => router.push('/live')} style={styles.mode}>
                <View style={styles.modeTop}>
                  <Icon name="people" size={26} color={colors.onAccent} />
                </View>
                <Txt variant="heading" tone="onAccent">
                  {t('live.title')}
                </Txt>
                <Txt variant="small" tone="onAccent" numberOfLines={3} style={{ opacity: 0.88 }}>
                  {t('live.home')}
                </Txt>
              </HeroCard>
            )}
          </View>
        </FadeInUp>
      )}

      {shown.street && FEATURED && (
        <FadeInUp index={7} style={{ gap: space.md }}>
          <SectionHeader title={t('home.featured')} actionLabel={t('common.seeAll')} onAction={() => router.push('/street')} />
          <HeroCard
            color={FEATURED.color}
            watermark="mic"
            onPress={() => router.push({ pathname: '/street/[episode]', params: { episode: FEATURED.id } })}
          >
            <View style={styles.modeTop}>
              <Txt variant="tiny" tone="onAccent">
                {t('home.streetTitle').toUpperCase()}
              </Txt>
              {!streetResults[FEATURED.id] && <Badge label={t('street.new').toUpperCase()} bg={colors.onAccent} fg={FEATURED.color} />}
            </View>
            <Txt variant="title" tone="onAccent" numberOfLines={2}>
              {L(FEATURED.title)}
            </Txt>
            <Txt variant="small" tone="onAccent" style={{ opacity: 0.88 }} numberOfLines={1}>
              {L(FEATURED.location)} · {t('street.asked', { n: FEATURED.peopleAsked })}
            </Txt>
          </HeroCard>
        </FadeInUp>
      )}

      {topic.sheet}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  stats: { flexDirection: 'row', alignItems: 'flex-end', gap: space.lg },
  lives: { alignItems: 'flex-end', gap: 6, paddingBottom: 8 },
  heroLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  progress: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: 2 },
  heroCta: { marginTop: space.sm, alignSelf: 'flex-start', minWidth: 160 },
  bleed: { marginHorizontal: -space.lg },
  tiles: { paddingHorizontal: space.lg, gap: space.md },
  pair: { flexDirection: 'row', gap: space.md },
  mode: { flex: 1, minHeight: 168 },
  modeTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
});
