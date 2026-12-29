import { Redirect, router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Confetti, FadeInUp, Pop, PopIn, useCountUp } from '@/components/motion';
import { QuestionPicture } from '@/components/QuestionPicture';
import { AnswerReveal, ProgressDots, QuestionView, TimerBar } from '@/components/quiz';
import { CoinChip } from '@/components/status';
import { Badge, Button, Card, HeroCard, Icon, Screen, SectionHeader, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { questionById } from '@/data';
import { useCategoryLook } from '@/hooks/useCategories';
import { opponentName, useDuelQuestions, useDuels } from '@/hooks/useDuels';
import { useQuestionTimer } from '@/hooks/useQuestionTimer';
import { useT } from '@/i18n';
import type { PlayableQuestion } from '@/lib/daily';
import { DUEL_COINS, outcome, total, type DuelAnswer } from '@/lib/duel';
import { QUESTION_TIME_MS, scoreAnswer } from '@/lib/scoring';
import { getApi, useIsLive, type ApiDuel } from '@/services/api';
import { useWallet } from '@/store/useWalletStore';
import { haptic } from '@/services/haptics';
import { goBack } from '@/services/nav';
import { appLink, copyText, shareMessage } from '@/services/share';
import { useProfile } from '@/hooks/useProfile';
import { useGame, type AnswerLog } from '@/store/useGameStore';
import { useReducedMotion } from '@/theme/motion';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function DuelScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { duels, failed, refresh } = useDuels(2000);
  // The duel as it was saved a moment ago, until the list catches up with it.
  const [saved, setSaved] = useState<ApiDuel | null>(null);
  const listed = duels?.find((d) => d.id === id);
  const duel = listed?.mine ? listed : saved?.id === id ? saved : listed;

  if (!duels && !saved) return <DuelLoading failed={failed} retry={refresh} />;
  if (!duel) return <Redirect href="/duels" />;
  return <DuelBody key={duel.id} duel={duel} onSaved={setSaved} refresh={refresh} />;
}

/** Your turn, or the result. The turn waits for its questions; the result shows at once and lists them when they come. */
function DuelBody({ duel, onSaved, refresh }: { duel: ApiDuel; onSaved: (saved: ApiDuel) => void; refresh: () => void }) {
  const questions = useDuelQuestions(duel);
  if (duel.mine) return <DuelResult duel={duel} questions={questions.list ?? []} refresh={refresh} />;
  if (!questions.list) return <DuelLoading failed={questions.failed} retry={questions.refresh} />;
  return <DuelTurn duel={duel} questions={questions.list} onSaved={onSaved} />;
}

function DuelLoading({ failed, retry }: { failed: boolean; retry: () => void }) {
  const { colors } = useTheme();
  const { t } = useT();
  return (
    <Screen>
      <TopBar title={t('duel.title')} />
      {failed ? (
        <Card style={{ alignItems: 'center', gap: space.md }}>
          <Icon name="cloud-offline-outline" size={32} color={colors.textMuted} />
          <Txt tone="muted" center>
            {t('duel.loadFailed')}
          </Txt>
          <Button small label={t('invite.retry')} kind="secondary" onPress={retry} />
        </Card>
      ) : (
        <Txt tone="muted" center>
          …
        </Txt>
      )}
    </Screen>
  );
}

export default requireSignIn(DuelScreen);

/** An answer as played, with the time it took, which is what the server scores. */
type Played = DuelAnswer & { ms: number };

/** Your 5 questions. The server scores them when you finish, and shows the opponent's result only then. */
function DuelTurn({ duel, questions, onSaved }: { duel: ApiDuel; questions: PlayableQuestion[]; onSaved: (saved: ApiDuel) => void }) {
  const { t, lang } = useT();
  const recordMissed = useGame((s) => s.recordMissed);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Played[]>([]);
  const [revealed, setRevealed] = useState<AnswerLog | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [finished, setFinished] = useState(false);
  const [sending, setSending] = useState<'sending' | 'failed'>('sending');
  const [pending, setPending] = useState<Played[]>([]);

  const pq = questions[index];
  const isLast = index >= questions.length - 1;
  const name = opponentName(duel, lang);
  const score = total(answers);

  const answer = useCallback(
    (pick: number | null, elapsedMs: number) => {
      if (revealed) return;
      const correct = pick === 0;
      const log: AnswerLog = {
        questionId: pq.question.id,
        pick,
        mark: pick === null ? 'timeout' : correct ? 'correct' : 'wrong',
        points: scoreAnswer(correct, elapsedMs),
      };
      setAnswers((a) => [...a, { mark: log.mark, points: log.points, pick, ms: elapsedMs }]);
      setRevealed(log);
      if (correct) haptic.success();
      else haptic.error();
    },
    [revealed, pq],
  );

  const timer = useQuestionTimer(`${duel.id}:${pq.question.id}`, !revealed && !confirmQuit && !finished, QUESTION_TIME_MS, () =>
    answer(null, QUESTION_TIME_MS),
  );

  /** Send the turn. The points shown while playing are only a preview; the server's answer is what counts. */
  const send = async (all: Played[]) => {
    setFinished(true);
    setPending(all);
    setSending('sending');
    try {
      const result = await getApi().duels.submitTurn(
        duel.id,
        all.map((a) => ({ pick: a.pick ?? null, ms: a.ms })),
      );
      // Review plays from the built-in bank, so only its questions are kept for it.
      recordMissed(all.flatMap((a, i) => (a.mark === 'correct' || !questionById(duel.questions[i]) ? [] : [duel.questions[i]])));
      onSaved(result);
    } catch {
      setSending('failed');
    }
  };

  const next = () => {
    if (isLast) return void send(answers);
    setRevealed(null);
    setIndex((i) => i + 1);
  };

  const midTurn = answers.length > 0 && !finished;
  usePreventRemove(midTurn, () => setConfirmQuit(true));

  if (finished) {
    return (
      <Screen>
        <TopBar title={t('duel.title')} />
        <Card style={{ alignItems: 'center', gap: space.md }}>
          <Icon name={sending === 'failed' ? 'cloud-offline-outline' : 'flash'} size={32} color={modeColors.duel} />
          <Txt tone="muted" center>
            {sending === 'failed' ? t('duel.sendFailed') : t('duel.sending')}
          </Txt>
          {sending === 'failed' && <Button small label={t('invite.retry')} kind="secondary" onPress={() => void send(pending)} />}
        </Card>
      </Screen>
    );
  }

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar
        left="close"
        onLeft={() => (midTurn ? setConfirmQuit(true) : goBack())}
        center={<ProgressDots marks={answers.map((a) => a.mark)} total={questions.length} current={index} />}
        right={
          <Pop trigger={score}>
            <Txt variant="bodyStrong" style={styles.score}>
              {score}
            </Txt>
          </Pop>
        }
      />
      <View style={{ gap: space.sm }}>
        <Txt variant="small" tone="muted">
          {t('duel.title')} · {name} · {t('quiz.question', { n: index + 1, total: questions.length })}
        </Txt>
        <TimerBar remaining={timer.remaining} limit={QUESTION_TIME_MS} stopped={!!revealed} />
      </View>

      <QuestionView
        pq={pq}
        revealed={revealed}
        onPick={(choice) => {
          haptic.tap();
          answer(choice, timer.elapsed());
        }}
      />

      {revealed && (
        <AnswerReveal
          pq={pq}
          revealed={revealed}
          badge={revealed.mark === 'correct' ? `+${revealed.points} ${t('common.pts')}` : undefined}
          nextLabel={isLast ? t('quiz.finish') : t('quiz.next')}
          onNext={next}
        />
      )}

      <ConfirmDialog
        visible={confirmQuit}
        title={t('duel.quitTitle')}
        body={t('duel.quitBody')}
        confirmLabel={t('quiz.quitConfirm')}
        cancelLabel={t('quiz.quitCancel')}
        destructive
        onCancel={() => setConfirmQuit(false)}
        onConfirm={() => {
          setConfirmQuit(false);
          // Unanswered questions count as timeouts, as in the Daily Challenge.
          const rest: Played[] = questions.slice(answers.length).map(() => ({ mark: 'timeout', points: 0, pick: null, ms: QUESTION_TIME_MS }));
          void send([...answers, ...rest]);
        }}
      />
    </Screen>
  );
}

function DuelResult({ duel, questions, refresh }: { duel: ApiDuel; questions: PlayableQuestion[]; refresh: () => void }) {
  const live = useIsLive();
  const { colors } = useTheme();
  const look = useCategoryLook();
  const { t, L, lang } = useT();
  const profile = useProfile();
  const [copied, setCopied] = useState(false);
  const mine = duel.mine!;
  const theirs = duel.theirs;
  const name = opponentName(duel, lang);
  const result = theirs ? outcome(mine, theirs) : null;
  const claiming = useRef(false);

  // Ask the server to pay out. It pays once however often this runs, so a failed try is simply retried on the next refresh.
  useEffect(() => {
    if (!theirs || !result || duel.claimed || claiming.current) return;
    claiming.current = true;
    getApi()
      .duels.claim(duel.id)
      .then(() => {
        if (result === 'win') haptic.success();
        // Live: the server paid into the wallet; read it back.
        if (live) void useWallet.getState().refresh();
        refresh();
      })
      .catch(() => {
        claiming.current = false;
      });
  }, [duel, theirs, result, refresh, live]);

  // On this phone a guest is "You"; in what a friend receives, "Someone".
  const myName = profile?.name ?? t('ranks.you');
  const shareName = profile?.name ?? t('duel.someone');
  const share = duel.share;
  const canReply = share?.kind === 'reply';
  const canShareChallenge = share?.kind === 'challenge';
  const topic = look(duel.category);

  let title: string;
  if (result === 'win') title = t('duel.win');
  else if (result === 'loss') title = t('duel.loss', { name });
  else if (result === 'draw') title = t('duel.draw');
  else if (duel.opponent.kind === 'open') title = t('duel.waitingCode');
  else title = t('duel.waitingFor', { name });

  // All four carry white text in both themes.
  const heroBg =
    result === 'win'
      ? colors.successStrong
      : result === 'loss'
        ? colors.dangerStrong
        : result === 'draw'
          ? colors.goldStrong
          : modeColors.duel;

  return (
    <Screen>
      <TopBar
        title={t('duel.title')}
        right={
          <View>
            <Badge label={topic.name} bg={topic.soft} fg={topic.fg} />
          </View>
        }
      />

      <PopIn>
        <HeroCard color={heroBg} align="center">
          <Pop trigger={result}>
            <Txt variant="title" tone="onAccent" center>
              {title}
            </Txt>
          </Pop>
          <View style={styles.versus}>
            <Side name={myName} score={total(mine)} highlight />
            <Txt variant="heading" tone="onAccent" style={{ opacity: 0.8 }}>
              vs
            </Txt>
            <Side name={duel.opponent.kind === 'open' ? '?' : name} score={theirs ? total(theirs) : null} />
          </View>
          {result && duel.claimed && (
            <PopIn delay={300} style={{ marginTop: space.xs }}>
              <CoinChip amount={duel.coins || DUEL_COINS[result]} prefix="+" variant="onColor" />
            </PopIn>
          )}
        </HeroCard>
      </PopIn>

      {share && (
        <FadeInUp index={1}>
          <Card>
            <Button
              label={canReply ? t('duel.shareReply') : t('duel.share')}
              icon="share-social"
              onPress={() =>
                shareMessage(
                  t(canReply ? 'duel.replyText' : 'duel.shareText', {
                    name: shareName,
                    topic: topic.name,
                    score: total(mine),
                    link: appLink('/duel/join', share.code),
                    code: share.code,
                  }),
                )
              }
            />
            <View style={[styles.code, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
              <Txt selectable variant="small" style={{ fontFamily: 'monospace' }}>
                {share.code}
              </Txt>
            </View>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <Button
                small
                kind="secondary"
                icon={copied ? 'checkmark' : 'copy-outline'}
                label={copied ? t('duel.copied') : t('duel.copy')}
                style={{ flex: 1 }}
                onPress={async () => setCopied(await copyText(share.code))}
              />
              {canShareChallenge && duel.status === 'waiting' && !live && (
                <Button small kind="secondary" icon="enter-outline" label={t('duel.haveReply')} style={{ flex: 1 }} onPress={() => router.push('/duel/join')} />
              )}
            </View>
            {!live && (
              <Txt variant="small" tone="muted">
                {t('duel.demoNote')}
              </Txt>
            )}
          </Card>
        </FadeInUp>
      )}

      <FadeInUp index={2}>
        <SectionHeader title={t('duel.result')} />
      </FadeInUp>
      {questions.map((pq, i) => {
        const tint = look(pq.question.category);
        return (
          <FadeInUp key={pq.question.id} index={Math.min(3 + i, 10)}>
            <Card style={{ gap: space.sm }}>
              <View style={styles.qHead}>
                <View style={[styles.qNum, { backgroundColor: tint.soft }]}>
                  <Txt variant="small" style={{ fontWeight: '800', color: tint.fg }}>
                    {i + 1}
                  </Txt>
                </View>
                <Txt variant="bodyStrong" style={{ flex: 1 }}>
                  {L(pq.question.text)}
                </Txt>
              </View>
              <QuestionPicture picture={pq.question.picture} small />
              <View style={styles.right}>
                <Icon name="checkmark-circle" size={16} color={colors.success} />
                <Txt variant="small" tone="success" style={{ fontWeight: '700', flex: 1 }}>
                  {L(pq.question.choices[0])}
                </Txt>
              </View>
              <View style={styles.marks}>
                <Mark label={myName} answer={mine[i]} />
                <Mark label={name} answer={theirs?.[i]} />
              </View>
            </Card>
          </FadeInUp>
        );
      })}

      <FadeInUp index={Math.min(3 + questions.length, 10)} style={{ gap: space.md }}>
        {result && (
          <Button
            label={t('duel.rematch')}
            icon="refresh"
            onPress={() =>
              router.replace({
                pathname: '/duel/new',
                params: {
                  friend: duel.opponent.kind === 'friend' ? duel.opponent.id : 'anyone',
                  category: duel.category,
                  level: duel.level,
                },
              })
            }
          />
        )}
        <Button label={t('duel.back')} kind="secondary" onPress={() => router.dismissTo('/duels')} />
      </FadeInUp>

      <Confetti fire={result === 'win'} />
    </Screen>
  );
}

/** Counts up from zero when the number first appears, then follows it. */
function useCountFromZero(value: number, ms = 900): number {
  const reduced = useReducedMotion();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return useCountUp(armed || reduced ? value : 0, ms);
}

function Side({ name, score, highlight }: { name: string; score: number | null; highlight?: boolean }) {
  const { colors } = useTheme();
  const shown = useCountFromZero(score ?? 0);
  return (
    <View style={styles.side}>
      {/* The ring keeps the avatar readable on any outcome colour. */}
      <View style={[styles.ring, { borderColor: colors.onAccent }]}>
        <Avatar name={name} size={52} color={highlight ? colors.primaryStrong : undefined} />
      </View>
      <Txt variant="small" tone="onAccent" numberOfLines={1} style={{ fontWeight: '700' }}>
        {name}
      </Txt>
      <Txt variant="number" tone="onAccent" style={{ fontVariant: ['tabular-nums'] }}>
        {score === null ? '–' : shown}
      </Txt>
    </View>
  );
}

function Mark({ label, answer }: { label: string; answer?: DuelAnswer }) {
  const { colors } = useTheme();
  const { t } = useT();
  const icon = !answer ? 'hourglass-outline' : answer.mark === 'correct' ? 'checkmark-circle' : answer.mark === 'wrong' ? 'close-circle' : 'time';
  const color = !answer ? colors.textMuted : answer.mark === 'correct' ? colors.success : colors.danger;
  const text = !answer
    ? t('duel.notPlayed')
    : answer.mark === 'correct'
      ? `+${answer.points}`
      : answer.mark === 'wrong'
        ? t('duel.wrongShort')
        : t('duel.timeoutShort');
  return (
    <View style={[styles.mark, { backgroundColor: colors.surfaceAlt }]}>
      <Icon name={icon} size={18} color={color} />
      <View style={{ flex: 1 }}>
        <Txt variant="tiny" tone="muted" numberOfLines={1}>
          {label}
        </Txt>
        <Txt variant="small" style={{ fontWeight: '700', color }}>
          {text}
        </Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  score: { minWidth: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  versus: { flexDirection: 'row', alignItems: 'center', gap: space.md, alignSelf: 'stretch', marginTop: space.xs },
  side: { alignItems: 'center', gap: 4, flex: 1 },
  ring: { borderWidth: 2, borderRadius: radius.pill, padding: 2 },
  code: { padding: space.md, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed' },
  qHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  qNum: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  marks: { flexDirection: 'row', gap: space.sm },
  mark: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm, borderRadius: radius.sm },
});
