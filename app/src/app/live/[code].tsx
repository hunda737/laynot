import { Redirect, router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConnectionSign } from '@/components/lobby/ConnectionSign';
import { NextGame } from '@/components/lobby/NextGame';
import { StartCountdown } from '@/components/lobby/StartCountdown';
import { HowToPlay, PracticeQuestion } from '@/components/lobby/Waiting';
import { Confetti, FadeInUp, Pop, PopIn, useCountUp } from '@/components/motion';
import { QuestionPicture } from '@/components/QuestionPicture';
import { ProgressDots, QuestionView, RevealPanel, TimerBar } from '@/components/quiz';
import { CoinChip } from '@/components/status';
import { ChoiceBars } from '@/components/StreetStats';
import { Badge, Button, Card, HeroCard, Icon, Screen, TopBar, Txt } from '@/components/ui';
import { requireSignIn } from '@/components/RequireSignIn';
import { useCategoryLook } from '@/hooks/useCategories';
import { useRoom, type RoomHandle } from '@/hooks/useRoom';
import { useRoomOptions } from '@/hooks/useRoomOptions';
import { useT, type StringKey } from '@/i18n';
import { isRoomCode, LIVE_MIN_PLAYERS, LIVE_TIME_MS, playable } from '@/lib/live';
import { againChoice } from '@/lib/liveTopic';
import { lobbyPlayers, topRows, TOP_SHOWN } from '@/lib/lobby';
import { myMarks, myStanding, type GoneReason } from '@/lib/roomClient';
import { ApiError, getApi, useIsLive, type RoomPlayerView, type RoomStandingRow, type RoomTopic } from '@/services/api';
import { haptic } from '@/services/haptics';
import { roomLink, shareMessage } from '@/services/share';
import { type AnswerLog } from '@/store/useGameStore';
import { fixed, medals, modeColors, radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

function LiveRoomScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  if (!code || !isRoomCode(code)) return <Redirect href="/live" />;
  return <Game key={code} code={code} />;
}

export default requireSignIn(LiveRoomScreen, 'room');

type Dialog = { kind: 'leave' } | { kind: 'close' } | { kind: 'kick'; id: string; name: string };

function Game({ code }: { code: string }) {
  const live = useIsLive();
  const { colors } = useTheme();
  const { t, L } = useT();
  const look = useCategoryLook();
  const room = useRoom(code);
  const s = room.snapshot;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [leaving, setLeaving] = useState(false);

  const me = s ? myStanding(s) : null;
  // Zero until the final results appear, so the score counts up on the last screen.
  const shownScore = useCountUp(me?.score ?? 0, 900);

  const inGame = s?.phase === 'question' || s?.phase === 'reveal';
  const hostInLobby = s?.phase === 'lobby' && room.isHost;
  // Not once the room is gone for this phone: the guard would block the way out, with no dialog on screen.
  const needsConfirm = !room.gone && (inGame || hostInLobby);
  usePreventRemove(needsConfirm && !leaving, () => setDialog({ kind: hostInLobby ? 'close' : 'leave' }));

  const rank1 = s?.phase === 'final' && me?.rank === 1;
  const gameId = s?.gameId;
  useEffect(() => {
    if (rank1) haptic.success();
  }, [rank1, gameId]);

  // Navigate only after the guard above is off, or it would block the exit.
  useEffect(() => {
    if (leaving) router.dismissTo('/live');
  }, [leaving]);

  const leaveNow = () => {
    room.leave();
    setLeaving(true);
  };
  const close = () => (needsConfirm ? setDialog({ kind: hostInLobby ? 'close' : 'leave' }) : leaveNow());

  const dialogEl = (
    <ConfirmDialog
      visible={dialog !== null}
      title={dialog?.kind === 'kick' ? t('live.kickTitle', { name: dialog.name }) : dialog?.kind === 'close' ? t('live.closeTitle') : t('live.leaveTitle')}
      body={dialog?.kind === 'kick' ? t('live.kickBody') : dialog?.kind === 'close' ? t('live.closeBody') : t('live.leaveBody')}
      confirmLabel={dialog?.kind === 'kick' ? t('live.kick') : dialog?.kind === 'close' ? t('live.closeRoom') : t('live.leave')}
      cancelLabel={t('common.cancel')}
      destructive
      onCancel={() => setDialog(null)}
      onConfirm={() => {
        const d = dialog;
        setDialog(null);
        if (d?.kind === 'kick') room.kick(d.id);
        else leaveNow();
      }}
    />
  );

  const banner =
    room.status === 'reconnecting' || room.status === 'offline' ? (
      <View style={[styles.banner, { backgroundColor: colors.dangerSoft, borderColor: colors.danger }]}>
        <Icon name="cloud-offline" size={18} color={colors.danger} />
        <Txt variant="small" tone="danger" style={{ flex: 1 }}>
          {room.status === 'offline' ? t('live.offline') : t('live.reconnecting')}
        </Txt>
        {room.status === 'offline' && <Button small kind="secondary" label={t('live.retry')} onPress={room.retry} />}
      </View>
    ) : null;

  // ---------- The room is gone ----------
  // The next game may be this very room, once someone has left it: then only the connection starts over.
  const joinNext = (next: string) => {
    if (next === code) return room.playHere();
    room.leave();
    router.replace({ pathname: '/live/[code]', params: { code: next } });
  };
  if (room.gone) return <Gone reason={room.gone} onPlayHere={room.playHere} onJoin={joinNext} />;

  // ---------- Connecting ----------
  if (!s) {
    return (
      <Screen>
        <TopBar left="close" onLeft={close} title={t('live.title')} />
        {banner}
        {room.status !== 'offline' && (
          <Txt tone="muted" center>
            {t('live.connecting')}
          </Txt>
        )}
        {!live && (
          <Txt variant="small" tone="muted" center>
            {t('live.demoNote')}
          </Txt>
        )}
      </Screen>
    );
  }

  // ---------- Lobby ----------
  if (s.phase === 'lobby') {
    const host = s.players.find((p) => p.host);
    const enough = s.players.length >= LIVE_MIN_PLAYERS;
    return (
      <Screen>
        <TopBar left="close" onLeft={close} title={t('live.title')} />
        {banner}
        <PopIn>
          <HeroCard color={modeColors.live} align="center" pattern="rings">
            {s.topic?.category ? <Txt tone="onAccent">{t('live.lobbyTopic', { name: look(s.topic.category).name })}</Txt> : null}
            <Txt variant="tiny" tone="onAccent" style={{ opacity: 0.85 }}>
              {t('live.codeLabel').toUpperCase()}
            </Txt>
            <Txt tone="onAccent" style={styles.code}>
              {code}
            </Txt>
            {!room.isHost && host ? <Txt tone="onAccent">{t('live.hostedBy', { name: host.name })}</Txt> : null}
            <Button small kind="ink" icon="share-social" label={t('live.shareCode')} onPress={() => shareRoom(t('live.shareText', { code }), code)} />
          </HeroCard>
        </PopIn>

        <FadeInUp index={1} style={styles.lobbyHead}>
          <Txt variant="heading" style={{ flex: 1 }}>
            {t('live.lobby')}
          </Txt>
          <Pop trigger={s.players.length}>
            <Badge icon="people" label={t('live.joined', { n: s.players.length, max: s.maxPlayers })} bg={modeColors.live} fg={colors.onAccent} />
          </Pop>
        </FadeInUp>
        {room.canCountDown && <StartCountdown startsIn={room.startsIn} isHost={room.isHost} onSet={room.countdown} />}
        {room.isHost ? (
          <>
            <Button
              label={t('live.start')}
              icon="play"
              disabled={!enough}
              onPress={() => {
                haptic.tap();
                room.start();
              }}
            />
            {!enough && !room.notice && (
              <Txt variant="small" tone="muted" center>
                {t('live.needPlayers')}
              </Txt>
            )}
          </>
        ) : room.startsIn !== null ? null : (
          <Txt tone="muted" center>
            {t('live.waitingHost', { name: host?.name ?? '' })}
          </Txt>
        )}
        <Notice room={room} />
        <ConnectionSign quality={room.status === 'live' ? room.quality : null} />
        <PracticeQuestion />
        <HowToPlay />
        <LobbyList
          players={s.players}
          you={s.you}
          onKick={room.isHost ? (p) => setDialog({ kind: 'kick', id: p.id, name: p.name }) : undefined}
        />
        {!live && (
          <Txt variant="small" tone="muted" center>
            {t('live.demoNote')}
          </Txt>
        )}
        {dialogEl}
      </Screen>
    );
  }

  // ---------- Final ----------
  if (s.phase === 'final') {
    const rows = s.standings ?? [];
    const coins = s.coins ?? 0;
    return (
      <Screen>
        <TopBar left="close" onLeft={leaveNow} title={t('live.final')} />
        {banner}
        {me && (
          <PopIn>
            <HeroCard color={me.rank === 1 ? colors.successStrong : modeColors.live} align="center">
              <Icon name="trophy" size={40} color={colors.onAccent} />
              <Txt variant="title" tone="onAccent" center>
                {t('live.place', { rank: me.rank, total: rows.length })}
              </Txt>
              <Txt variant="number" tone="onAccent" style={{ fontVariant: ['tabular-nums'] }}>
                {shownScore}{' '}
                <Txt variant="heading" tone="onAccent">
                  {t('common.pts')}
                </Txt>
              </Txt>
              <PopIn delay={300} style={{ marginTop: space.xs }}>
                <CoinChip amount={coins} prefix="+" variant="onColor" />
              </PopIn>
            </HeroCard>
          </PopIn>
        )}
        {/* The host is the one who opens the next room. */}
        {!room.isHost && <NextGame onJoin={joinNext} holdMs={RESULT_HOLD_MS} />}
        <StandingsList rows={rows} you={s.you} />
        <FadeInUp delay={300} style={{ gap: space.md }}>
          <PlayAgain onBefore={room.leave} maxPlayers={s.maxPlayers} total={s.total} topic={s.topic} />
          <Button label={t('live.leave')} kind="secondary" onPress={leaveNow} />
        </FadeInUp>
        <Confetti fire={me?.rank === 1} />
      </Screen>
    );
  }

  // ---------- Question / reveal ----------
  const i = s.index;
  const pq = s.question ? playable(s.question) : null;
  if (!pq) {
    // The server sent a question this app does not know (an older app against a newer bank).
    return (
      <Screen>
        <TopBar left="close" onLeft={leaveNow} title={t('live.title')} />
        <Txt tone="muted" center>
          {t('live.joinFailed')}
        </Txt>
        <Button label={t('live.back')} kind="secondary" onPress={leaveNow} />
      </Screen>
    );
  }

  const mine = s.yours[i];
  // Your answer to the current question stays hidden until the reveal.
  const shown = s.phase === 'question' ? i : i + 1;
  let score = 0;
  for (let n = 0; n < shown; n++) score += s.yours[n]?.points ?? 0;
  const header = (
    <TopBar
      left="close"
      onLeft={close}
      center={<ProgressDots marks={myMarks(s, shown)} total={s.total} current={i} />}
      right={
        <Pop trigger={score}>
          <Txt variant="bodyStrong" style={styles.score}>
            {score}
          </Txt>
        </Pop>
      }
    />
  );
  const where = (
    <Txt variant="small" tone="muted">
      {t('live.title')} · {code} · {t('quiz.question', { n: i + 1, total: s.total })}
    </Txt>
  );

  if (s.phase === 'question') {
    const picked = mine ? mine.pick : room.pendingPick;
    const locked = mine !== null || room.pendingPick !== null;
    // The phones stop at 15 s. The server may wait a moment longer for answers already on their way.
    const timeUp = !locked && room.remaining === 0;
    const answeredCount = s.players.filter((p) => p.answered).length;
    // Two rows at most, so a big room doesn't push the screen around. The count above covers the rest.
    const faces = s.players.length > MAX_FACES ? MAX_FACES - 1 : MAX_FACES;
    return (
      <Screen edges={['top', 'bottom', 'left', 'right']}>
        {header}
        {banner}
        <View style={{ gap: space.sm }}>
          {where}
          <TimerBar remaining={room.remaining} limit={LIVE_TIME_MS} />
        </View>
        {locked ? (
          <Card style={{ gap: space.md }}>
            <Txt variant="question">{L(pq.question.text)}</Txt>
            <QuestionPicture picture={pq.question.picture} />
            <View style={[styles.locked, { backgroundColor: colors.surfaceAlt }]}>
              <PopIn style={[styles.lockIcon, { backgroundColor: modeColors.live }]}>
                <Icon name="lock-closed" size={16} color={colors.onAccent} />
              </PopIn>
              <Txt variant="bodyStrong" style={{ flex: 1 }}>
                {picked === null || picked === undefined ? t('quiz.timeout') : L(pq.question.choices[picked])}
              </Txt>
            </View>
            <Txt tone="muted">{t('live.locked')}</Txt>
          </Card>
        ) : (
          <QuestionView
            key="question"
            pq={pq}
            revealed={null}
            onPick={(choice) => {
              if (timeUp) return;
              haptic.tap();
              room.answer(choice);
            }}
          />
        )}
        {timeUp && (
          <Txt variant="bodyStrong" center>
            {t('quiz.timeout')}
          </Txt>
        )}
        <Notice room={room} />
        <View style={{ gap: space.sm }}>
          <Txt variant="small" tone="muted">
            {t('live.answered', { n: answeredCount, total: s.players.length })}
          </Txt>
          {/* Each face pops as that player answers. Scale only, so nothing around the answers moves. */}
          <View style={styles.faces}>
            {s.players.slice(0, faces).map((p) => (
              <Pop key={p.id} trigger={p.answered} style={{ opacity: p.answered ? 1 : 0.3 }}>
                <Avatar name={p.name} size={30} color={p.id === s.you ? colors.primaryStrong : undefined} />
              </Pop>
            ))}
            {s.players.length > faces && (
              <Txt variant="small" tone="muted" style={styles.moreFaces}>
                +{s.players.length - faces}
              </Txt>
            )}
          </View>
        </View>
        {dialogEl}
      </Screen>
    );
  }

  // Reveal
  const log: AnswerLog = {
    questionId: pq.question.id,
    pick: mine?.pick ?? null,
    mark: !mine || mine.pick === null ? 'timeout' : mine.pick === 0 ? 'correct' : 'wrong',
    points: mine?.points ?? 0,
  };
  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      {header}
      {banner}
      {where}
      <Countdown remaining={room.remaining} length={(s.endsAtServer ?? s.startedAtServer) - s.startedAtServer} />
      {/* Same key as in the question phase: after a timeout the answers stay put and only show the result. */}
      <QuestionView key="question" pq={pq} revealed={log} onPick={() => {}} />
      <RevealPanel pq={pq} revealed={log} badge={log.mark === 'correct' ? `+${log.points} ${t('common.pts')}` : undefined}>
        <ChoiceBars question={pq.question} order={pq.order} pick={log.pick} pcts={s.picks ?? [0, 0, 0, 0]} title={t('live.roomAnswers')} bg={colors.bg} />
      </RevealPanel>
      {dialogEl}
    </Screen>
  );
}

/** A result stays up at least this long before a waiting player is taken to the next game. */
const RESULT_HOLD_MS = 10_000;
/** After these the player may want the event's next game. Not after being removed, or while playing on another phone. */
const NEXT_AFTER: GoneReason[] = ['not_found', 'full', 'started', 'host_left', 'admin', 'expired'];

/** Faces shown while a question is answered. */
const MAX_FACES = 18;

/** The reveal belongs to the whole room, so nobody taps Next: a bar counts down to the next question. */
function Countdown({ remaining, length }: { remaining: number; length: number }) {
  const { t } = useT();
  return (
    <View style={{ gap: space.xs }}>
      <Txt variant="small" tone="muted">
        {t('live.nextIn', { n: Math.ceil(remaining / 1000) })}
      </Txt>
      <TimerBar remaining={remaining} limit={Math.max(length, 1)} stopped />
    </View>
  );
}

/** A refusal that does not end the game, such as pressing Start before anyone has joined. */
function Notice({ room }: { room: RoomHandle }) {
  const { t } = useT();
  if (!room.notice) return null;
  const text = room.notice === 'need_players' ? t('live.needPlayers') : room.notice === 'too_late' ? t('live.tooLate') : t('live.noticeGeneric');
  return (
    <Txt variant="small" tone="danger" center>
      {text}
    </Txt>
  );
}

/** Why you can't be in this room, with a way out. */
function Gone({ reason, onPlayHere, onJoin }: { reason: GoneReason; onPlayHere: () => void; onJoin: (code: string) => void }) {
  const { colors } = useTheme();
  const { t } = useT();
  return (
    <Screen>
      <TopBar left="close" onLeft={() => router.dismissTo('/live')} title={t('live.title')} />
      <PopIn>
        <Card style={{ alignItems: 'center', gap: space.md }}>
          <Icon name="alert-circle" size={40} color={colors.textMuted} />
          <Txt variant="heading" center>
            {t(`live.gone.${reason}` as StringKey)}
          </Txt>
          <Txt tone="muted" center>
            {t(`live.goneBody.${reason}` as StringKey)}
          </Txt>
        </Card>
      </PopIn>
      {NEXT_AFTER.includes(reason) && <NextGame onJoin={onJoin} />}
      {reason === 'replaced' && <Button label={t('live.playHere')} icon="play" onPress={onPlayHere} />}
      <Button label={t('live.back')} kind={reason === 'replaced' ? 'secondary' : undefined} onPress={() => router.dismissTo('/live')} />
    </Screen>
  );
}

/** Opens a fresh room with the same size, number of questions and topic, leaving this finished one first. Only for who may host. */
function PlayAgain({ onBefore, maxPlayers, total, topic }: { onBefore: () => void; maxPlayers: number; total: number; topic?: RoomTopic }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { data: options } = useRoomOptions();
  if (!options?.canCreate) return null;
  return (
    <>
      <Button
        label={busy ? t('live.creating') : t('live.again')}
        icon="refresh"
        disabled={busy}
        onPress={async () => {
          setBusy(true);
          setFailed(false);
          try {
            const { create } = getApi().rooms;
            // The topic may have been hidden or removed since. Then play any topic rather than not at all.
            const next = await create(againChoice(options, { maxPlayers, total, topic })).catch((e: unknown) => {
              if (e instanceof ApiError && e.code === 'topic_invalid') return create(againChoice(options, { maxPlayers, total }));
              throw e;
            });
            onBefore();
            router.replace({ pathname: '/live/[code]', params: { code: next.code } });
          } catch {
            setFailed(true);
            setBusy(false);
          }
        }}
      />
      {failed && (
        <Txt variant="small" tone="danger" center>
          {t('live.createFailed')}
        </Txt>
      )}
    </>
  );
}

/** Who is in the lobby. A big room shows the first few and a count; the host can open the rest, to remove someone. */
function LobbyList({ players, you, onKick }: { players: RoomPlayerView[]; you: string; onKick?: (p: RoomPlayerView) => void }) {
  const { t } = useT();
  const [all, setAll] = useState(false);
  const { shown, hidden } = lobbyPlayers(players, you, all ? players.length : undefined);
  return (
    <View style={{ gap: space.md }}>
      <View style={styles.grid}>
        {/* Keyed by player, so only someone who just joined pops in. */}
        {shown.map((p) => (
          <PopIn key={p.id}>
            <PlayerChip player={p} you={p.id === you} onKick={onKick && !p.host ? () => onKick(p) : undefined} />
          </PopIn>
        ))}
        {hidden > 0 && (
          <Txt variant="bodyStrong" tone="muted" style={{ alignSelf: 'center' }}>
            {t('live.more', { n: hidden })}
          </Txt>
        )}
      </View>
      {onKick && (hidden > 0 || all) && (
        <Button small kind="secondary" label={all ? t('live.showFewer') : t('live.showAll', { n: players.length })} onPress={() => setAll(!all)} />
      )}
    </View>
  );
}

function PlayerChip({ player, you, onKick }: { player: RoomPlayerView; you?: boolean; onKick?: () => void }) {
  const { colors } = useTheme();
  const { t } = useT();
  return (
    <View
      style={[
        styles.chip,
        { backgroundColor: you ? colors.primarySoft : colors.surface, borderColor: you ? colors.primary : colors.border, opacity: player.connected ? 1 : 0.5 },
      ]}
    >
      <Avatar name={player.name} size={28} color={you ? colors.primaryStrong : undefined} />
      <View>
        <Txt variant="small" numberOfLines={1} style={{ fontWeight: '700', maxWidth: 110 }}>
          {player.name}
        </Txt>
        {(player.host || !player.connected) && (
          <Txt variant="tiny" tone="muted">
            {!player.connected ? t('live.away') : t('live.hostBadge')}
          </Txt>
        )}
      </View>
      {onKick && (
        <Pressable accessibilityRole="button" accessibilityLabel={t('live.kick')} hitSlop={8} onPress={onKick}>
          <Icon name="close-circle" size={20} color={colors.textMuted} />
        </Pressable>
      )}
    </View>
  );
}

/** The top of the ranking. Someone further down sees their own row under it. */
function StandingsList({ rows, you }: { rows: RoomStandingRow[]; you: string }) {
  const { t } = useT();
  const { top, mine } = topRows(rows, you);
  return (
    <View style={{ gap: space.sm }}>
      {rows.length > TOP_SHOWN && (
        <Txt variant="small" tone="muted">
          {t('live.top', { n: TOP_SHOWN, total: rows.length })}
        </Txt>
      )}
      {top.map((r, index) => (
        <StandingRow key={r.id} row={r} index={index} isYou={r.id === you} />
      ))}
      {mine && (
        <>
          <Txt tone="muted" center>
            ···
          </Txt>
          <StandingRow row={mine} index={top.length} isYou />
        </>
      )}
    </View>
  );
}

function StandingRow({ row: r, index, isYou }: { row: RoomStandingRow; index: number; isYou: boolean }) {
  const { colors } = useTheme();
  const medal = r.rank <= medals.length ? medals[r.rank - 1] : undefined;
  return (
    <FadeInUp
      index={index}
      style={[styles.row, { backgroundColor: isYou ? colors.primarySoft : colors.surface, borderColor: isYou ? colors.primary : colors.border }]}
    >
      <View style={[styles.rank, medal ? { backgroundColor: medal } : null]}>
        <Txt variant="small" style={[styles.rankText, { color: medal ? fixed.ink : colors.text }]}>
          {r.rank}
        </Txt>
      </View>
      <Avatar name={r.name} color={isYou ? colors.primaryStrong : undefined} />
      <Txt variant="bodyStrong" style={{ flex: 1 }} numberOfLines={1}>
        {r.name}
      </Txt>
      <Txt variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
        {r.score}
      </Txt>
    </FadeInUp>
  );
}

const styles = StyleSheet.create({
  moreFaces: { alignSelf: 'center', fontWeight: '700' },
  code: { fontSize: 48, lineHeight: 60, fontWeight: '900', letterSpacing: 10, fontVariant: ['tabular-nums'] },
  score: { minWidth: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  lobbyHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: space.md, padding: 4, borderRadius: radius.pill, borderWidth: 1 },
  locked: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md },
  lockIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  faces: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1 },
  rank: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  rankText: { fontWeight: '800', fontVariant: ['tabular-nums'] },
});

/** Inside Telegram the invite also carries a link that opens the Mini App straight into the room. */
function shareRoom(message: string, code: string) {
  const link = roomLink(code);
  return shareMessage(link ? `${message}\n${link}` : message);
}
