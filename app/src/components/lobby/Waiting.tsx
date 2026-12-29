import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { QuestionView, RevealPanel } from '@/components/quiz';
import { Button, Card, Txt } from '@/components/ui';
import { PRACTICE } from '@/data/practice';
import { useT } from '@/i18n';
import type { AnswerLog } from '@/store/useGameStore';
import { fixed, modeColors, space } from '@/theme/tokens';

/** A question to try while waiting. It stays on this phone: no points, no coins, nothing recorded. */
export function PracticeQuestion() {
  const { t } = useT();
  const [pick, setPick] = useState<number | null>(null);
  const log: AnswerLog | null = pick === null ? null : { questionId: PRACTICE.question.id, pick, mark: pick === 0 ? 'correct' : 'wrong', points: 0 };
  return (
    <Card style={{ gap: space.md }}>
      <QuestionView pq={PRACTICE} revealed={log} onPick={setPick} label={t('live.practice')} />
      {log && (
        <>
          <RevealPanel pq={PRACTICE} revealed={log} />
          <Button small kind="secondary" icon="refresh" label={t('live.practiceAgain')} onPress={() => setPick(null)} />
        </>
      )}
    </Card>
  );
}

const STEPS = ['live.how1', 'live.how2', 'live.how3'] as const;

export function HowToPlay() {
  const { t } = useT();
  return (
    <Card style={{ gap: space.md }}>
      <Txt variant="heading">{t('live.how')}</Txt>
      {STEPS.map((key, i) => (
        <View key={key} style={styles.step}>
          <View style={styles.number}>
            <Txt variant="small" style={{ color: fixed.white, fontWeight: '800' }}>
              {i + 1}
            </Txt>
          </View>
          <Txt style={{ flex: 1 }}>{t(key)}</Txt>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  number: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: modeColors.live },
});
