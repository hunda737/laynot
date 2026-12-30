import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Field } from '@/components/Field';
import { NextGame } from '@/components/lobby/NextGame';
import { FadeInUp, PopIn, Shake } from '@/components/motion';
import { Badge, Button, Card, HeroCard, Icon, Screen, TopBar, Txt, type IconName } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useApiData } from '@/hooks/useApiData';
import { useRoomOptions } from '@/hooks/useRoomOptions';
import { useT, type StringKey } from '@/i18n';
import { isRoomCode } from '@/lib/live';
import { playedPools, togglePool } from '@/lib/liveTopic';
import { getApi, useIsLive, type RoomOptions, type RoomTopic } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function LiveHome() {
  const serverMode = useIsLive();
  const { colors } = useTheme();
  const { t } = useT();
  const stats = useGame((s) => s.liveStats);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Counts failed attempts, so the field shakes again each time.
  const [fails, setFails] = useState(0);
  // A code was refused, so offer the event's next game.
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState<'host' | 'join' | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const options = useRoomOptions();
  // An admin's choices for the next room. An empty size means the largest allowed.
  const [size, setSize] = useState('');
  // Empty means the number set in the portal.
  const [count, setCount] = useState('');
  const [topic, setTopic] = useState<RoomTopic>({});

  const canChoose = options.data?.canChoose ?? false;
  const sizeNumber = size === '' ? (options.data?.maxPlayers ?? 0) : Number(size);
  const sizeBad = canChoose && (sizeNumber < (options.data?.minPlayers ?? 0) || sizeNumber > (options.data?.maxPlayers ?? 0));
  const countNumber = count === '' ? (options.data?.questions ?? 0) : Number(count);
  const { minQuestions, maxQuestions } = options.data ?? {};
  const canCount = canChoose && minQuestions !== undefined && maxQuestions !== undefined;
  const countBad = canCount && (countNumber < minQuestions || countNumber > maxQuestions);

  const fail = (message: string) => {
    setFails((n) => n + 1);
    setError(message);
  };

  const host = async () => {
    setBusy('host');
    setHostError(null);
    try {
      // The server issues the code, so two rooms can never share one.
      const room = await getApi().rooms.create(canChoose ? { ...topic, maxPlayers: sizeNumber, ...(canCount && count !== '' ? { questions: countNumber } : {}) } : undefined);
      options.refresh(); // the room has used some of its pool
      router.push({ pathname: '/live/[code]', params: { code: room.code } });
    } catch {
      setHostError(t('live.createFailed'));
    } finally {
      setBusy(null);
    }
  };

  const join = async () => {
    if (!isRoomCode(code)) return fail(t('live.badCode'));
    setBusy('join');
    try {
      const found = await getApi().rooms.lookup(code);
      if (!found.ok) {
        const reasons: Record<typeof found.reason, StringKey> = {
          not_found: 'live.err.notFound',
          full: 'live.err.full',
          started: 'live.err.started',
          closed: 'live.err.closed',
        };
        setRefused(true);
        return fail(t(reasons[found.reason]));
      }
      router.push({ pathname: '/live/[code]', params: { code } });
    } catch {
      fail(t('live.joinFailed'));
    } finally {
      setBusy(null);
    }
  };

  const joinNext = (next: string) => {
    setRefused(false); // or it would keep asking, and move the player, behind the game
    router.push({ pathname: '/live/[code]', params: { code: next } });
  };

  return (
    <Screen>
      <TopBar title={t('live.title')} />
      <PopIn>
        <HeroCard color={modeColors.live} align="center" pattern="rings">
          <View style={styles.heroIcon}>
            <Icon name="people" size={30} color={colors.onAccent} />
          </View>
          <Txt tone="onAccent" center>
            {t('live.home')}
          </Txt>
          {stats.played > 0 && (
            <View style={{ marginTop: space.xs }}>
              <Badge
                icon="trophy"
                label={t('live.stats', { played: stats.played, wins: stats.wins })}
                bg="rgba(255,255,255,0.2)"
                fg={colors.onAccent}
              />
            </View>
          )}
        </HeroCard>
      </PopIn>

      {options.data?.canCreate && (
        <FadeInUp index={1}>
          <Card style={{ gap: space.md }}>
            <CardHead icon="radio" title={t('live.host')} body={t('live.hostBody')} />
            {canChoose && (
              <>
                <Field
                  label={t('live.roomSize')}
                  value={size}
                  onChangeText={(v) => setSize(v.replace(/\D/g, '').slice(0, 3))}
                  placeholder={String(options.data.maxPlayers)}
                  keyboardType="number-pad"
                  maxLength={3}
                  error={sizeBad ? t('live.sizeRange', { min: options.data.minPlayers, max: options.data.maxPlayers }) : null}
                />
                {canCount && (
                  <Field
                    label={t('live.questionCount')}
                    value={count}
                    onChangeText={(v) => setCount(v.replace(/\D/g, '').slice(0, 2))}
                    placeholder={String(options.data.questions)}
                    keyboardType="number-pad"
                    maxLength={2}
                    error={countBad ? t('live.sizeRange', { min: minQuestions, max: maxQuestions }) : null}
                  />
                )}
                <TopicPicker options={options.data} perGame={countNumber} value={topic} onChange={setTopic} />
              </>
            )}
            <Button label={busy === 'host' ? t('live.creating') : t('live.host')} icon="radio" disabled={busy !== null || sizeBad || countBad} onPress={host} />
            {hostError && (
              <Txt variant="small" tone="danger">
                {hostError}
              </Txt>
            )}
          </Card>
        </FadeInUp>
      )}
      {options.failed && (
        <Card style={{ gap: space.sm }}>
          <Txt variant="small" tone="muted">
            {t('live.optionsFailed')}
          </Txt>
          <Button small kind="secondary" label={t('live.retry')} onPress={options.refresh} />
        </Card>
      )}

      <FadeInUp index={2}>
        <Card>
          <CardHead icon="keypad" title={t('live.join')} />
          <Shake trigger={fails}>
            <Field
              label={t('live.joinBody')}
              value={code}
              onChangeText={(v) => {
                setCode(v.replace(/\D/g, '').slice(0, 4));
                setError(null);
              }}
              placeholder="0000"
              keyboardType="number-pad"
              maxLength={4}
              onSubmitEditing={join}
              error={error}
              style={{ letterSpacing: 8, textAlign: 'center', fontSize: 22 }}
            />
          </Shake>
          <Button
            label={busy === 'join' ? t('live.checking') : t('live.joinCta')}
            kind="secondary"
            icon="enter-outline"
            onPress={join}
            disabled={code.length !== 4 || busy !== null}
          />
        </Card>
      </FadeInUp>

      {refused && <NextGame onJoin={joinNext} />}

      {!serverMode && (
        <FadeInUp index={3}>
          <Txt variant="small" tone="muted" center>
            {t('live.demoNote')}
          </Txt>
        </FadeInUp>
      )}
    </Screen>
  );
}

export default requireSignIn(LiveHome);

/** What the room plays: one pool or several mixed, one category, or anything. The active pool is the default. */
function TopicPicker({ options, perGame, value, onChange }: { options: RoomOptions; perGame: number; value: RoomTopic; onChange: (t: RoomTopic) => void }) {
  const { t, L } = useT();
  const active = options.pools.find((p) => p.active);
  const pools = playedPools(value, active?.id);
  const [one] = options.pools.filter((p) => pools.length === 1 && p.id === pools[0]);
  // Pools can share questions, so only the server can count several together. New options mean a room was opened.
  const ids = [...pools].sort((a, b) => a - b);
  const mixed = useApiData(`pool-count:${ids.join(',')}`, () => getApi().rooms.poolCount(ids), { enabled: ids.length > 1, tick: options }).data;
  const total = pools.length > 1 ? mixed?.total : (one?.total ?? one?.usable);
  const left = pools.length > 1 ? mixed?.left : one?.left;
  const usable = value.category ? options.categories.find((c) => c.id === value.category)?.usable : total;
  return (
    <View style={{ gap: space.sm }}>
      <Txt variant="small" style={{ fontWeight: '700' }}>
        {t('live.topic')}
      </Txt>
      {options.pools.length > 1 && (
        <Txt variant="small" tone="muted">
          {t('live.poolsHint')}
        </Txt>
      )}
      <View style={styles.topics}>
        {!active && <TopicChip label={t('live.anyTopic')} selected={pools.length === 0 && !value.category} onPress={() => onChange({})} />}
        {options.pools.map((p) => (
          <TopicChip
            key={`pool:${p.id}`}
            label={p.active ? t('live.activePool', { name: p.name }) : p.name}
            selected={pools.includes(p.id)}
            onPress={() => onChange(togglePool(value, p.id, active?.id))}
          />
        ))}
        {options.categories.map((c) => (
          <TopicChip key={`cat:${c.id}`} label={L(c.name)} selected={c.id === value.category} onPress={() => onChange({ category: c.id })} />
        ))}
      </View>
      {total !== undefined && left !== undefined && (
        <Txt variant="small" tone="muted">
          {t(left < perGame && total >= perGame ? 'live.poolEnding' : 'live.poolLeft', { left, total })}
        </Txt>
      )}
      {usable !== undefined && usable < perGame && (
        <Txt variant="small" tone="danger">
          {t('live.topicShort', { n: usable })}
        </Txt>
      )}
    </View>
  );
}

function TopicChip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.topic, { backgroundColor: selected ? modeColors.live : colors.surfaceAlt, borderColor: selected ? modeColors.live : colors.border }]}
    >
      <Txt variant="small" tone={selected ? 'onAccent' : undefined} style={{ fontWeight: '700' }}>
        {label}
      </Txt>
    </Pressable>
  );
}

function CardHead({ icon, title, body }: { icon: IconName; title: string; body?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.cardHead}>
      <View style={[styles.cardIcon, { backgroundColor: modeColors.live }]}>
        <Icon name={icon} size={18} color={colors.onAccent} />
      </View>
      <View style={{ flex: 1 }}>
        <Txt variant="heading">{title}</Txt>
        {body ? (
          <Txt variant="small" tone="muted">
            {body}
          </Txt>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heroIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  topics: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  topic: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, borderWidth: 1 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cardIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
