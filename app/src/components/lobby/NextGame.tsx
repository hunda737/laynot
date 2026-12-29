import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';

import { Button, Card, Txt } from '@/components/ui';
import { useEventRoom } from '@/hooks/useEventRoom';
import { useT, type StringKey } from '@/i18n';
import { nextStep, roomToEnter } from '@/lib/lobby';
import { modeColors, space } from '@/theme/tokens';

/**
 * The way into the event's next game, for a player who has none now. If there is a room to join it offers it. If
 * not, it waits and takes them in when one opens, but not before `holdMs`, which leaves time to read a result.
 * Shows nothing while no event is on, unless `always` (they came by the event link).
 */
export function NextGame({ onJoin, always = false, holdMs = 0 }: { onJoin: (code: string) => void; always?: boolean; holdMs?: number }) {
  const { t } = useT();
  const step = nextStep(useEventRoom(always), always);
  const [held, setHeld] = useState(holdMs > 0);
  // Someone who has been waiting is taken in. Someone who finds a room open right away is asked, except by the link.
  const waited = useRef(always);
  const joined = useRef(false);

  useEffect(() => {
    if (holdMs <= 0) return;
    const id = setTimeout(() => setHeld(false), holdMs);
    return () => clearTimeout(id);
  }, [holdMs]);

  const join = useEffectEvent((code: string) => {
    if (joined.current) return;
    joined.current = true;
    onJoin(code);
  });
  const code = step.kind === 'join' ? step.code : null;
  useEffect(() => {
    if (step.kind === 'wait') waited.current = true;
    const go = roomToEnter(step, waited.current, held);
    if (go) join(go);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `step` is new on every render; its kind and code are what matter
  }, [step.kind, code, held]);

  if (step.kind === 'none') return null;
  if (step.kind === 'join') {
    return (
      <Card style={{ gap: space.md }}>
        <Txt variant="heading" center>
          {t('live.nextOpen')}
        </Txt>
        <Button icon="play" label={t('live.nextJoin')} onPress={() => onJoin(step.code)} />
      </Card>
    );
  }
  return (
    <Card style={{ gap: space.md, alignItems: 'center' }}>
      <ActivityIndicator color={modeColors.live} />
      <Txt variant="heading" center>
        {t('live.nextWait')}
      </Txt>
      <Txt tone="muted" center>
        {t(`live.nextWhy.${step.why}` as StringKey)}
      </Txt>
      <Txt variant="small" tone="muted" center>
        {t('live.nextStay')}
      </Txt>
    </Card>
  );
}
