import { StyleSheet, View } from 'react-native';

import { Button, Card, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import { formatCountdown } from '@/lib/clock';
import { COUNTDOWN_CHOICES } from '@/lib/live';
import { space } from '@/theme/tokens';

/** The time left until the game starts by itself. The host sets, changes and cancels it. */
export function StartCountdown({ startsIn, isHost, onSet }: { startsIn: number | null; isHost: boolean; onSet: (seconds: number) => void }) {
  const { t } = useT();
  if (startsIn === null && !isHost) return null;
  return (
    <Card style={{ gap: space.md, alignItems: 'center' }}>
      {startsIn !== null ? (
        <>
          <Txt variant="bodyStrong" center>
            {t('live.startsIn')}
          </Txt>
          <Txt accessibilityRole="timer" style={styles.clock}>
            {formatCountdown(startsIn)}
          </Txt>
          {isHost && <Button small kind="secondary" icon="close" label={t('live.cancelCountdown')} onPress={() => onSet(0)} />}
        </>
      ) : (
        <>
          <Txt variant="bodyStrong" center>
            {t('live.setCountdown')}
          </Txt>
          <View style={styles.choices}>
            {COUNTDOWN_CHOICES.map((s) => (
              <Button key={s} small kind="secondary" label={s < 60 ? t('live.seconds', { n: s }) : t('live.minutes', { n: s / 60 })} onPress={() => onSet(s)} />
            ))}
          </View>
          <Txt variant="small" tone="muted" center>
            {t('live.countdownHint')}
          </Txt>
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  clock: { fontSize: 44, lineHeight: 54, fontWeight: '900', fontVariant: ['tabular-nums'] },
  choices: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
});
