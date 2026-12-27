import { router, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useQuizAd } from '@/components/AdBanner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Pop } from '@/components/motion';
import { AnswerReveal, ProgressDots, QuestionView, TimerBar } from '@/components/quiz';
import { Button, Screen, TopBar, Txt } from '@/components/ui';
import { useQuestionTimer } from '@/hooks/useQuestionTimer';
import { useT } from '@/i18n';
import type { Question } from '@/data/bank/builder';
import type { PlayableQuestion } from '@/lib/daily';
import { forReview, revealed as revealedView, toLog, toPlayable } from '@/lib/liveDaily';
import { ApiError, type DailySummary, type ServedQuestion } from '@/services/api/contracts';
import { answerDaily, fetchDaily, nextDaily } from '@/services/api/core';
import { haptic } from '@/services/haptics';
import { useTelegramCloseGuard } from '@/services/telegram';
import { useLiveDaily } from '@/store/useLiveDailyStore';
import type { AnswerLog } from '@/store/useGameStore';
import { space } from '@/theme/tokens';

type Phase =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error' }
  | { kind: 'playing'; served: ServedQuestion; pq: PlayableQuestion };

/** The Daily Challenge on the server: it serves each question, times it, scores it and keeps the attempt. */
export function LiveDailyPlay() {
  const { t } = useT();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [logs, setLogs] = useState<AnswerLog[]>([]);
  const [reveal, setReveal] = useState<{ pq: PlayableQuestion; log: AnswerLog } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [done, setDone] = useState(false);
  // What the result page needs, collected as the round goes.
  const reviewed = useRef<Record<string, Question>>({});
  const summary = useRef<DailySummary | null>(null);
  const allLogs = useRef<AnswerLog[]>([]);
  const logCount = useRef(0);
  const banner = useQuizAd('daily', {});

  const finishNow = useCallback(
    (s: DailySummary) => {
      useLiveDaily.getState().finish(s, allLogs.current, reviewed.current);
      setDone(true);
      router.replace('/daily/result');
    },
    [],
  );

  // Asks the server for the next question. The caller shows the spinner first (the first load starts in it).
  const load = useCallback(async () => {
    try {
      const res = await nextDaily();
      if (res.finished && res.summary) return finishNow(res.summary);
      if (!res.question) return setPhase({ kind: 'error' });
      // Resuming mid-round: the earlier answers show as dots, from the server's marks.
      if (res.question.idx > 0 && logCount.current < res.question.idx) {
        const state = await fetchDaily().catch(() => null);
        if (state) setLogs(state.answers.map((a) => ({ questionId: `daily-${a.idx}`, pick: null, mark: a.mark, points: a.points })));
      }
      setPhase({ kind: 'playing', served: res.question, pq: toPlayable(res.question) });
    } catch (e) {
      setPhase(e instanceof ApiError && e.code === 'daily_unavailable' ? { kind: 'unavailable' } : { kind: 'error' });
    }
  }, [finishNow]);

  useEffect(() => {
    // Fetching on mount: `load` only sets state after the server answers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    logCount.current = logs.length;
  }, [logs.length]);

  const served = phase.kind === 'playing' ? phase.served : null;
  const pq = phase.kind === 'playing' ? phase.pq : null;

  const answer = useCallback(
    async (pick: number | null, elapsedMs: number) => {
      if (!served || !pq || reveal || submitting) return;
      setSubmitting(true);
      setSubmitFailed(false);
      try {
        const res = await answerDaily(served.idx, pick, Math.round(elapsedMs));
        const log = toLog(pq, res);
        const r = forReview(pq, res);
        reviewed.current[pq.question.id] = r.question;
        // The result page reviews with the right answer first, so keep the pick in that space.
        const kept = [...allLogs.current];
        kept[served.idx] = { ...log, pick: r.pick };
        allLogs.current = kept;
        setLogs((l) => [...l.slice(0, served.idx), log]);
        setReveal({ pq: revealedView(pq, res), log });
        if (res.finished && res.summary) summary.current = res.summary;
        if (res.mark === 'correct') haptic.success();
        else haptic.error();
      } catch {
        setSubmitFailed(true);
      } finally {
        setSubmitting(false);
      }
    },
    [served, pq, reveal, submitting],
  );

  const timer = useQuestionTimer(
    pq?.question.id ?? 'none',
    !!pq && !reveal && !submitting && !confirmQuit,
    served?.remainingMs ?? served?.timeLimitMs ?? 20_000,
    () => void answer(null, served?.timeLimitMs ?? 0),
  );

  const next = () => {
    if (summary.current) return finishNow(summary.current);
    setReveal(null);
    setPhase({ kind: 'loading' });
    void load();
  };

  const midRound = !done && (logs.length > 0 || !!reveal);
  usePreventRemove(midRound, () => setConfirmQuit(true));
  useTelegramCloseGuard(midRound);
  const onClose = () => (midRound ? setConfirmQuit(true) : router.dismissTo('/home'));

  const score = logs.reduce((sum, a) => sum + a.points, 0);

  if (phase.kind !== 'playing') {
    return (
      <Screen edges={['top', 'bottom', 'left', 'right']}>
        <TopBar left="close" onLeft={() => router.dismissTo('/home')} />
        <View style={styles.center}>
          {phase.kind === 'loading' ? null : (
            <>
              <Txt variant="title" center>
                {phase.kind === 'unavailable' ? t('live.dailyUnavailableTitle') : t('live.retryTitle')}
              </Txt>
              <Txt tone="muted" center>
                {phase.kind === 'unavailable' ? t('live.dailyUnavailableBody') : t('live.dailyError')}
              </Txt>
              {phase.kind === 'error' && (
                <Button
                  label={t('live.retry')}
                  onPress={() => {
                    setPhase({ kind: 'loading' });
                    void load();
                  }}
                />
              )}
            </>
          )}
        </View>
      </Screen>
    );
  }

  const shown = reveal?.pq ?? phase.pq;
  const last = served!.idx >= served!.total - 1;

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <TopBar
        left="close"
        onLeft={onClose}
        center={<ProgressDots marks={logs.map((a) => a.mark)} total={served!.total} current={served!.idx} />}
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
          {t('quiz.question', { n: served!.idx + 1, total: served!.total })}
        </Txt>
        <TimerBar remaining={timer.remaining} limit={served!.remainingMs || served!.timeLimitMs} stopped={!!reveal || submitting} />
      </View>

      <QuestionView
        pq={shown}
        revealed={reveal?.log ?? null}
        onPick={(choice) => {
          haptic.tap();
          void answer(choice, timer.elapsed());
        }}
      />
      {submitFailed && (
        <Txt tone="danger" center>
          {t('live.dailySubmitError')}
        </Txt>
      )}

      {reveal && (
        <AnswerReveal
          ad={banner}
          pq={reveal.pq}
          revealed={reveal.log}
          badge={reveal.log.mark === 'correct' ? `+${reveal.log.points} ${t('common.pts')}` : undefined}
          nextLabel={last ? t('quiz.finish') : t('quiz.next')}
          onNext={next}
        />
      )}

      <ConfirmDialog
        visible={confirmQuit}
        title={t('quiz.quitTitle')}
        body={t('quiz.quitBody')}
        confirmLabel={t('quiz.quitConfirm')}
        cancelLabel={t('quiz.quitCancel')}
        destructive
        onConfirm={() => {
          setConfirmQuit(false);
          setDone(true);
          router.dismissTo('/home');
        }}
        onCancel={() => setConfirmQuit(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md },
  score: { minWidth: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
