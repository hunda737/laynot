import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AdBanner, useQuizAd } from '@/components/AdBanner';
import { Confetti, FadeInUp, PopIn, useCountUp } from '@/components/motion';
import { OutOfLivesSheet } from '@/components/OutOfLivesSheet';
import { AnswerReveal, ProgressDots, QuestionView, TimerBar } from '@/components/quiz';
import { useRewardedAd } from '@/components/RewardedAd';
import { CoinChip, Hearts } from '@/components/status';
import { Button, HeroCard, Screen, TopBar, Txt } from '@/components/ui';
import type { CategoryId } from '@/data/questions';
import { useAdsLeft, useLives } from '@/hooks/useEconomy';
import { useQuestionTimer } from '@/hooks/useQuestionTimer';
import { useT, type StringKey } from '@/i18n';
import { HINT_COST } from '@/lib/economy';
import type { PlayableQuestion } from '@/lib/daily';
import { itemToPlayable, revealed as revealedView } from '@/lib/liveDaily';
import { QUESTION_TIME_MS, type AnswerMark } from '@/lib/scoring';
import { ApiError, type RoundAnswerResult, type RoundSummary, type RoundView } from '@/services/api/contracts';
import { answerRound, doubleRound, hintFifty, hintSkip, newRequestId, startRound } from '@/services/api/core';
import { haptic } from '@/services/haptics';
import { applyWallet } from '@/store/useWalletStore';
import { useGame, type AnswerLog } from '@/store/useGameStore';
import { space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

type Phase =
  | { kind: 'loading' }
  | { kind: 'noLives' }
  | { kind: 'blocked'; message: 'live.topicRest' | 'live.topicUnavailable' | 'live.topicBusy'; retry: boolean }
  | { kind: 'playing' }
  | { kind: 'done'; summary: RoundSummary; coins: number; doubled: boolean; next: RoundView | null };

/** The app's "Level" picker has `mixed`; the server calls it `auto`. */
const modeOf = (level: string) => (level === 'mixed' ? 'auto' : level);

/** A Topic Play round on the server: it picks the questions, scores them and pays the coins and lives. */
export function LiveTopicRound({ category, onAgain }: { category: CategoryId; onAgain: () => void }) {
  const { cat } = useTheme();
  const { t } = useT();
  const topicLevel = useGame((s) => s.topicLevel);
  const { lives } = useLives();
  const adsLeft = useAdsLeft();
  const ad = useRewardedAd();
  const banner = useQuizAd('topic', {});

  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [round, setRound] = useState<RoundView | null>(null);
  const [idx, setIdx] = useState(0);
  const [marks, setMarks] = useState<AnswerMark[]>([]);
  const [reveal, setReveal] = useState<{ pq: PlayableQuestion; log: AnswerLog; coins: number } | null>(null);
  const [hidden, setHidden] = useState<number[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<RoundAnswerResult | null>(null);
  const requestId = useRef('');

  const begin = useCallback(
    async (view?: RoundView) => {
      try {
        const v = view ?? (await startRound(category, modeOf(topicLevel)));
        applyWallet(v.wallet);
        setRound(v);
        setIdx(v.idx);
        // Earlier answers of a resumed round are not kept by the server; show them as neutral dots.
        setMarks(Array.from({ length: v.idx }, () => 'timeout' as const));
        setReveal(null);
        setHidden([]);
        setPending(null);
        setPhase({ kind: 'playing' });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'no_lives') setPhase({ kind: 'noLives' });
        else if (e instanceof ApiError && e.code === 'category_rest') setPhase({ kind: 'blocked', message: 'live.topicRest', retry: false });
        else if (e instanceof ApiError && e.code === 'category_unavailable') setPhase({ kind: 'blocked', message: 'live.topicUnavailable', retry: false });
        else setPhase({ kind: 'blocked', message: 'live.topicBusy', retry: true });
      }
    },
    [category, topicLevel],
  );

  useEffect(() => {
    // Start on mount: `begin` only sets state after the server answers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void begin();
  }, [begin]);

  const item = round ? round.items[idx - round.idx] : undefined;
  const pq = round && item ? itemToPlayable(item, round.category) : null;
  const isLast = !!round && idx >= round.total - 1;

  /** Show what the server said about an answer (or a skip). */
  const take = (res: RoundAnswerResult, shown: PlayableQuestion, pick: number | null) => {
    applyWallet(res.wallet);
    const mark: AnswerMark = res.mark === 'correct' ? 'correct' : res.mark === 'wrong' ? 'wrong' : 'timeout';
    setMarks((m) => [...m.slice(0, idx), mark]);
    if (res.mark === 'skipped') return;
    const log: AnswerLog = { questionId: shown.question.id, pick, mark, points: 0 };
    setReveal({ pq: revealedView(shown, res), log, coins: res.coins });
    if (mark === 'correct') haptic.success();
    else haptic.error();
  };

  const answer = useCallback(
    async (pick: number | null) => {
      if (!round || !pq || reveal || busy) return;
      setBusy(true);
      setNotice(null);
      // One key per question, so a retry after a dropped connection is never paid twice.
      if (!requestId.current) requestId.current = newRequestId();
      try {
        const res = await answerRound(round.roundId, idx, pick, requestId.current);
        requestId.current = '';
        setPending(res);
        take(res, pq, pick);
      } catch {
        setNotice(t('live.answerFailed'));
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `take` only reads state already listed
    [round, pq, reveal, busy, idx, t],
  );

  const timer = useQuestionTimer(
    pq?.question.id ?? 'none',
    phase.kind === 'playing' && !reveal && !busy && !ad.modal,
    QUESTION_TIME_MS,
    () => void answer(null),
    { holdOnPause: true },
  );

  /** Leave the question just answered: on to the next, or to the result. */
  const next = () => {
    const res = pending;
    if (res?.finished && res.summary) {
      setPhase({ kind: 'done', summary: res.summary, coins: res.summary.coins, doubled: res.summary.doubled, next: res.next });
      return;
    }
    setReveal(null);
    setHidden([]);
    setPending(null);
    setIdx((i) => i + 1);
  };

  const buyFifty = async () => {
    if (!round || busy) return;
    setBusy(true);
    try {
      const h = await hintFifty(round.roundId);
      applyWallet(h.wallet);
      haptic.tap();
      setHidden(h.removed);
    } catch (e) {
      setNotice(e instanceof ApiError && e.code === 'not_enough_coins' ? t('topics.notEnough') : t('live.answerFailed'));
    } finally {
      setBusy(false);
    }
  };

  const buySkip = async () => {
    if (!round || !pq || busy) return;
    setBusy(true);
    try {
      const res = await hintSkip(round.roundId);
      haptic.tap();
      take(res, pq, null);
      if (res.finished && res.summary) {
        setPhase({ kind: 'done', summary: res.summary, coins: res.summary.coins, doubled: res.summary.doubled, next: res.next });
      } else {
        setHidden([]);
        setIdx((i) => i + 1);
      }
    } catch (e) {
      setNotice(e instanceof ApiError && e.code === 'not_enough_coins' ? t('topics.notEnough') : t('live.answerFailed'));
    } finally {
      setBusy(false);
    }
  };

  const shownCorrect = useCountUp(phase.kind === 'done' ? phase.summary.correct : 0, 700);

  if (phase.kind === 'loading') return <Screen edges={['top', 'bottom', 'left', 'right']}><TopBar left="close" right={<Hearts />} /></Screen>;

  if (phase.kind === 'noLives') {
    return (
      <Screen edges={['top', 'bottom', 'left', 'right']}>
        <TopBar left="close" title={t(`cat.${category}` as StringKey)} right={<Hearts />} />
        <OutOfLivesSheet
          visible
          onLifeGained={() => {
            setPhase({ kind: 'loading' });
            void begin();
          }}
          onClose={() => (lives > 0 ? (setPhase({ kind: 'loading' }), void begin()) : router.dismissTo('/topics'))}
        />
      </Screen>
    );
  }

  if (phase.kind === 'blocked') {
    return (
      <Screen edges={['top', 'bottom', 'left', 'right']}>
        <TopBar left="close" title={t(`cat.${category}` as StringKey)} right={<Hearts />} />
        <View style={styles.center}>
          <Txt tone="muted" center>
            {t(phase.message)}
          </Txt>
          {phase.retry ? (
            <Button
              label={t('live.retry')}
              onPress={() => {
                setPhase({ kind: 'loading' });
                void begin();
              }}
            />
          ) : (
            <Button label={t('topics.other')} kind="secondary" onPress={() => router.dismissTo('/topics')} />
          )}
        </View>
      </Screen>
    );
  }

  if (phase.kind === 'done') {
    const { summary } = phase;
    const earned = phase.coins;
    return (
      <Screen edges={['top', 'bottom', 'left', 'right']}>
        <TopBar left="close" title={t(`cat.${category}` as StringKey)} right={<Hearts />} />
        <PopIn>
          <HeroCard color={cat[category].solid} align="center" watermark="trophy">
            <Txt variant="title" tone="onAccent">
              {t('topics.doneTitle')}
            </Txt>
            <Txt variant="number" tone="onAccent" center style={{ fontVariant: ['tabular-nums'] }}>
              {t('topics.doneScore', { n: shownCorrect, total: summary.total })}
            </Txt>
            <View style={{ marginTop: space.sm }}>
              <CoinChip amount={earned} prefix="+" variant="onColor" />
            </View>
          </HeroCard>
        </PopIn>
        {summary.status === 'out_of_lives' && (
          <Txt tone="muted" center>
            {t('topics.endedNoLives')}
          </Txt>
        )}
        <FadeInUp delay={200} style={{ gap: space.md }}>
          {summary.coins > 0 &&
            (phase.doubled ? (
              <Txt tone="success" center variant="bodyStrong">
                {t('topics.doubled')}
              </Txt>
            ) : (
              <Button
                label={adsLeft > 0 ? t('topics.double', { n: summary.coins }) : t('ad.capReached')}
                kind="sponsor"
                icon="play-circle"
                disabled={adsLeft <= 0}
                onPress={() =>
                  ad.show(t('ad.rewardCoins', { n: summary.coins }), () => {
                    if (!round) return;
                    doubleRound(round.roundId)
                      .then((d) => {
                        applyWallet(d.wallet);
                        setPhase({ ...phase, coins: d.coins, doubled: d.doubled });
                      })
                      .catch(() => setNotice(t('live.answerFailed')));
                  })
                }
              />
            ))}
          <Button label={t('topics.again')} icon="refresh" onPress={onAgain} />
          <Button label={t('topics.other')} kind="secondary" onPress={() => router.dismissTo('/topics')} />
        </FadeInUp>
        <AdBanner placement="result" seed="topic" />
        {ad.modal}
        <Confetti fire={summary.correct === summary.total} />
      </Screen>
    );
  }

  if (!round || !pq) return null;

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar left="close" center={<ProgressDots marks={marks} total={round.total} current={idx} />} right={<Hearts />} />

      <View style={{ gap: space.sm }}>
        <View style={styles.subRow}>
          <Txt variant="small" tone="muted">
            {t('quiz.question', { n: idx + 1, total: round.total })}
          </Txt>
          <CoinChip size="sm" />
        </View>
        <TimerBar remaining={timer.remaining} limit={QUESTION_TIME_MS} stopped={!!reveal || busy} />
      </View>

      <QuestionView
        pq={reveal?.pq ?? pq}
        revealed={reveal?.log ?? null}
        hidden={hidden}
        onPick={(choice) => {
          haptic.tap();
          void answer(choice);
        }}
      />

      {!reveal && (
        <View style={{ gap: space.sm }}>
          <View style={styles.hints}>
            <Button
              small
              kind="secondary"
              icon="git-compare"
              label={t('topics.hintFifty', { n: HINT_COST.fifty })}
              disabled={hidden.length > 0 || busy}
              onPress={() => void buyFifty()}
              style={{ flex: 1 }}
            />
            <Button
              small
              kind="secondary"
              icon="play-skip-forward"
              label={t('topics.hintSkip', { n: HINT_COST.skip })}
              disabled={busy}
              onPress={() => void buySkip()}
              style={{ flex: 1 }}
            />
          </View>
          {notice && (
            <Txt variant="small" tone="danger" center>
              {notice}
            </Txt>
          )}
        </View>
      )}

      {reveal && (
        <AnswerReveal
          ad={banner}
          pq={reveal.pq}
          revealed={reveal.log}
          badge={reveal.log.mark === 'correct' ? t('topics.coinsEarned', { n: reveal.coins }) : t('lives.lost')}
          nextLabel={isLast || pending?.finished ? t('quiz.finish') : t('quiz.next')}
          onNext={next}
        />
      )}
      {ad.modal}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md },
  subRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  hints: { flexDirection: 'row', gap: space.sm },
});
