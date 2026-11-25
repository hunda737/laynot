import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import { AdBanner } from '@/components/AdBanner';
import { Avatar } from '@/components/Avatar';
import { CategoryTile } from '@/components/CategoryTile';
import { GamesPreview } from '@/components/games/GamesPreview';
import { FadeInUp, PressableScale, useCountUp } from '@/components/motion';
import { Hearts } from '@/components/status';
import { Badge, Button, HeroCard, Icon, IconButton, ProgressBar, Screen, SectionHeader, Txt } from '@/components/ui';
import { CATEGORIES, QUESTIONS, type CategoryId } from '@/data/questions';
import { STREET_EPISODES } from '@/data/street';
import { useDuels } from '@/hooks/useDuels';
import { useNow } from '@/hooks/useNow';
import { useOpenTopic } from '@/hooks/useOpenTopic';
import { useT } from '@/i18n';
import { dailyNumber, dayKey, formatCountdown, msUntilNextDay } from '@/lib/clock';
import { DAILY_COUNT } from '@/lib/daily';
import { effectiveStreak, streakAtRisk } from '@/lib/streak';
import { useGame } from '@/store/useGameStore';
import { modeColors, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const QUESTION_COUNT = QUESTIONS.reduce<Partial<Record<CategoryId, number>>>((counts, q) => {
  counts[q.category] = (counts[q.category] ?? 0) + 1;
  return counts;
}, {});

/** Categories that have questions to play. */
const PLAYABLE = CATEGORIES.filter((c) => (QUESTION_COUNT[c.id] ?? 0) > 0);

/** The hand-lettered face on the points banner, loaded in the root layout. */
const HAND_FONT = 'PermanentMarker_400Regular';

/** Where the knot sits on the handle: high up, in the part the card leaves visible. */
const KNOT = { x: 12.4, y: 34 };

/** Wood grain for the handle, made once from a fixed seed so it never shifts between renders. */
const WOOD_GRAIN = (() => {
  let seed = 11;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const lines = [6.4, 7.7, 9, 10.6, 12.2, 13.6, 15, 16.2].map((x0) => {
    const phase = rand() * Math.PI * 2;
    const wave = 0.25 + rand() * 0.35;
    const points: string[] = [];
    for (let y = 0; y <= 260; y += 6) {
      // Lines push away from the knot, more strongly the closer they pass.
      const side = x0 < KNOT.x ? -1 : 1;
      const push = side * 3.2 * Math.exp(-((y - KNOT.y) ** 2) / 90) * Math.exp(-((x0 - KNOT.x) ** 2) / 12);
      const x = Math.min(16.8, Math.max(5.2, x0 + Math.sin(y / 23 + phase) * wave + push));
      points.push(`${x.toFixed(2)} ${y}`);
    }
    return { d: `M${points.join(' L')}`, width: 0.35 + rand() * 0.35, opacity: 0.25 + rand() * 0.3 };
  });
  const pores = Array.from({ length: 38 }, () => ({
    x: 5.6 + rand() * 10.8,
    y: rand() * 255,
    h: 0.8 + rand() * 1.8,
  }));
  return { lines, pores };
})();

/**
 * A round wooden handle with a metal clamp at the top, drawn tall enough to run off the
 * bottom of any card. The card clips the part that sticks out.
 */
function WoodHandle({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ pointerEvents: 'none' }, style]}>
      <Svg width={22} height={260} viewBox="0 0 22 260">
        <Defs>
          <LinearGradient id="wood" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#4E2C14" />
            <Stop offset="0.3" stopColor="#A06A38" />
            <Stop offset="0.55" stopColor="#C98E55" />
            <Stop offset="0.8" stopColor="#8A5A2C" />
            <Stop offset="1" stopColor="#4A2911" />
          </LinearGradient>
          <LinearGradient id="clampShadow" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#000000" stopOpacity={0.35} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0} />
          </LinearGradient>
          <LinearGradient id="clamp" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#D9DCE1" />
            <Stop offset="1" stopColor="#7C828C" />
          </LinearGradient>
        </Defs>
        <Rect x={5} y={0} width={12} height={260} fill="url(#wood)" />
        {/* Grain: wavy lines that bend around the knot */}
        {WOOD_GRAIN.lines.map((l, i) => (
          <Path key={`g${i}`} d={l.d} stroke="#4A2A12" strokeOpacity={l.opacity} strokeWidth={l.width} fill="none" />
        ))}
        {/* Pores */}
        {WOOD_GRAIN.pores.map((p, i) => (
          <Rect key={`p${i}`} x={p.x} y={p.y} width={0.45} height={p.h} rx={0.2} fill="#3B200C" fillOpacity={0.35} />
        ))}
        {/* Knot */}
        <Ellipse cx={KNOT.x} cy={KNOT.y} rx={2.6} ry={3.8} fill="#6B3F1C" fillOpacity={0.55} />
        <Ellipse cx={KNOT.x} cy={KNOT.y} rx={1.7} ry={2.6} fill="none" stroke="#3B200C" strokeOpacity={0.6} strokeWidth={0.5} />
        <Ellipse cx={KNOT.x} cy={KNOT.y} rx={0.8} ry={1.3} fill="#3B200C" fillOpacity={0.75} />
        {/* Polished highlight along the curve of the handle */}
        <Rect x={10.2} y={0} width={1.3} height={260} fill="#FFFFFF" fillOpacity={0.16} />
        {/* Shadow under the clamp */}
        <Rect x={5} y={8} width={12} height={5} fill="url(#clampShadow)" />
        {/* Clamp holding the banner */}
        <Rect x={2} y={0} width={18} height={8} rx={1.5} fill="url(#clamp)" />
        <Circle cx={6} cy={4} r={1.2} fill="#4B5058" />
        <Circle cx={16} cy={4} r={1.2} fill="#4B5058" />
      </Svg>
    </View>
  );
}

/** Paper colours for the points banner: warm white stock, dark ink, and a gold star. */
const PAPER = '#FBF8F1';
const PAPER_INK = '#16140F';
const PAPER_STAR = '#C28A00';

/** Small random paper marks, made once from a fixed seed so they never shift between renders. */
const PAPER_MARKS = (() => {
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const specks = Array.from({ length: 46 }, () => ({ x: rand() * 160, y: rand() * 90, r: 0.25 + rand() * 0.45 }));
  const fibers = Array.from({ length: 16 }, () => {
    const x = rand() * 160;
    const y = rand() * 90;
    const a = rand() * Math.PI;
    const len = 4 + rand() * 9;
    const bend = (rand() - 0.5) * 3;
    return `M${x.toFixed(1)} ${y.toFixed(1)} q${((Math.cos(a) * len) / 2).toFixed(1)} ${((Math.sin(a) * len) / 2 + bend).toFixed(1)} ${(Math.cos(a) * len).toFixed(1)} ${(Math.sin(a) * len).toFixed(1)}`;
  });
  return { specks, fibers };
})();

/** A sheet of white paper: soft darker edges, faint fibers and specks. Fills its parent. */
function PaperTexture() {
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]}>
      <Svg width="100%" height="100%" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <RadialGradient id="paperShade" cx="50%" cy="45%" rx="70%" ry="75%">
            <Stop offset="0.55" stopColor="#FFFFFF" stopOpacity={0} />
            <Stop offset="1" stopColor="#C9B994" stopOpacity={0.35} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={160} height={90} fill={PAPER} />
        {PAPER_MARKS.fibers.map((d, i) => (
          <Path key={`f${i}`} d={d} stroke="#CFC4AC" strokeOpacity={0.55} strokeWidth={0.35} fill="none" />
        ))}
        {PAPER_MARKS.specks.map((s, i) => (
          <Circle key={`s${i}`} cx={s.x} cy={s.y} r={s.r} fill="#B9AD93" fillOpacity={0.35} />
        ))}
        <Rect x={0} y={0} width={160} height={90} fill="url(#paperShade)" />
      </Svg>
    </View>
  );
}

/** The newest Beat the Street episode. */
const FEATURED = [...STREET_EPISODES].sort((a, b) => b.posted.localeCompare(a.posted))[0];

export default function Home() {
  const { colors } = useTheme();
  const { t, L } = useT();
  const now = useNow();
  const today = dayKey(now);
  const [scrollY] = useState(() => new Animated.Value(0));

  const profile = useGame((s) => s.profile);
  const streak = useGame((s) => s.streak);
  const history = useGame((s) => s.dailyHistory);
  const progress = useGame((s) => s.dailyProgress);
  const topicStats = useGame((s) => s.topicStats);
  const streetResults = useGame((s) => s.streetResults);
  const games = useGame((s) => s.gameResults);
  const gamesPoints = useGame((s) => s.gamesPoints);

  const record = history[today];
  const points = useMemo(() => Object.values(history).reduce((sum, r) => sum + r.score, 0) + gamesPoints, [history, gamesPoints]);
  const shownPoints = useCountUp(points);
  const atRisk = streakAtRisk(streak, today) && !record;
  // An at-risk streak still counts until today ends, so show the days it would keep.
  const streakShown = atRisk ? streak.current : effectiveStreak(streak, today);
  const answered = progress?.day === today ? progress.answers.length : 0;

  const { yourTurn } = useDuels(30_000);
  const topic = useOpenTopic();

  return (
    <Screen tabBarInset scrollY={scrollY}>
      <FadeInUp index={0} style={styles.top}>
        <Pressable
          style={styles.who}
          onPress={() => router.push(profile ? '/profile' : '/signup')}
          accessibilityRole="button"
        >
          <Avatar name={profile?.name} size={44} />
          <View style={{ flex: 1 }}>
            <Txt variant="title" numberOfLines={1}>
              {profile ? profile.name : t('profile.guest')}
            </Txt>
            {!profile && (
              <Txt variant="small" tone="primary" style={{ fontWeight: '700' }}>
                {t('home.signUp')}
              </Txt>
            )}
          </View>
        </Pressable>
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={atRisk ? t('home.atRisk', { n: streakShown }) : t('home.streakDays', { n: streakShown })}
        >
          <Icon name="flame" size={20} color={atRisk ? colors.gold : streakShown > 0 ? colors.primary : colors.textMuted} />
          <Txt variant="small" tone={atRisk ? 'gold' : 'text'} style={{ fontWeight: '800' }} numberOfLines={1}>
            {t('home.streakDays', { n: streakShown })}
          </Txt>
        </View>
        <Hearts
          size="md"
          showTimer={false}
          onPress={topic.lives > 0 ? () => router.push('/topics') : topic.showSheet}
        />
        <IconButton icon="settings-outline" label={t('settings.title')} onPress={() => router.push('/settings')} />
      </FadeInUp>

      <FadeInUp index={1}>
        <HeroCard color={colors.primaryStrong} pattern="none" glass compact>
          <View style={styles.heroRow}>
            <View style={styles.heroMain}>
              <View style={styles.heroHead}>
                <Txt variant="heading" tone="onAccent" numberOfLines={1} adjustsFontSizeToFit style={{ fontWeight: '800' }}>
                  {t('result.title', { n: dailyNumber(today) })}
                </Txt>
                <Txt variant="small" tone="onAccent" style={{ opacity: 0.9 }}>
                  {record
                    ? t('home.dailyNext', { time: formatCountdown(msUntilNextDay(now)) })
                    : t('home.dailyHeadline')}
                </Txt>
              </View>
              {record ? (
                <PressableScale
                  style={styles.seeLink}
                  onPress={() => router.push('/daily/result')}
                  accessibilityRole="link"
                  hitSlop={8}
                >
                  <Txt variant="bodyStrong" tone="onAccent" style={{ fontWeight: '800' }}>
                    {t('home.dailySee')}
                  </Txt>
                  <Icon name="arrow-forward" size={18} color={colors.onAccent} />
                </PressableScale>
              ) : (
                <>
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
                    small
                    onPress={() => router.push('/daily/play')}
                    style={styles.heroCta}
                  />
                </>
              )}
            </View>

            <View style={styles.banner}>
              {/* The handle runs off the bottom of the card; the card's rounded edge clips it. */}
              <WoodHandle style={styles.handle} />
              <PressableScale
                style={styles.pointsBox}
                onPress={() => router.push('/ranks')}
                accessibilityRole="button"
                accessibilityLabel={`${t('home.points')}: ${points}`}
              >
                <View style={styles.paper}>
                  <PaperTexture />
                </View>
                <View style={styles.pointsRow}>
                  <Icon name="star" size={20} color={PAPER_STAR} />
                  <Txt variant="number" numberOfLines={1} adjustsFontSizeToFit style={styles.pointsValue}>
                    {shownPoints.toLocaleString('en-US')}
                  </Txt>
                  <Txt variant="small" style={styles.pointsUnit}>
                    {t('common.pts')}
                  </Txt>
                </View>
              </PressableScale>
            </View>
          </View>
        </HeroCard>
      </FadeInUp>

      <FadeInUp index={2}>
        <AdBanner placement="home" size="large" />
      </FadeInUp>

      <FadeInUp index={3} style={{ gap: space.md }}>
        <SectionHeader title={t('home.categories')} actionLabel={t('common.seeAll')} onAction={() => router.push('/topics')} />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.bleed}
          contentContainerStyle={styles.tiles}
        >
          {PLAYABLE.map((c) => {
            const best = topicStats[c.id]?.best;
            return (
              <CategoryTile
                key={c.id}
                id={c.id}
                caption={best !== undefined ? t('topics.best', { n: best }) : t('home.catCount', { n: QUESTION_COUNT[c.id] ?? 0 })}
                onPress={() => topic.open(c.id)}
              />
            );
          })}
        </ScrollView>
      </FadeInUp>

      <FadeInUp index={4}>
        <GamesPreview today={games[today]} />
      </FadeInUp>

      <FadeInUp index={5} style={{ gap: space.md }}>
        <SectionHeader title={t('home.friendsTitle')} />
        <View style={styles.pair}>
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
        </View>
      </FadeInUp>

      {FEATURED && (
        <FadeInUp index={6} style={{ gap: space.md }}>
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
  streak: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  heroMain: { flex: 1, gap: space.md },
  heroHead: { gap: 2 },
  seeLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  pointsBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.sm + 2,
    paddingVertical: space.sm,
    borderRadius: 6,
    backgroundColor: PAPER,
    // Lifts the sheet off the card a little. The texture is clipped in `paper`, so this shadow isn't.
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  paper: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 6, overflow: 'hidden' },
  pointsRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  pointsValue: {
    fontFamily: HAND_FONT,
    // The font has one weight; asking for bold would make Android fall back to the system font.
    fontWeight: '400',
    letterSpacing: 0,
    fontSize: 32,
    lineHeight: 42,
    flexShrink: 1,
    color: PAPER_INK,
  },
  pointsUnit: {
    fontFamily: HAND_FONT,
    fontWeight: '400',
    fontSize: 15,
    color: PAPER_INK,
    alignSelf: 'flex-end',
    marginBottom: 8,
  },
  banner: { maxWidth: '46%', alignItems: 'center' },
  handle: { position: 'absolute', top: '100%', alignSelf: 'center' },
  progress: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  heroCta: { alignSelf: 'flex-start', minWidth: 120 },
  bleed: { marginHorizontal: -space.lg },
  tiles: { paddingHorizontal: space.lg, gap: space.md },
  pair: { flexDirection: 'row', gap: space.md },
  mode: { flex: 1, minHeight: 168 },
  modeTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
});
