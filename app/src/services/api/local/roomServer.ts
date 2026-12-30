import type { Bot } from '@/data/players';
import { translate } from '@/i18n';
import {
  answerMs,
  botLiveAnswer,
  FINAL_LINGER_MS,
  isRoomCode,
  LATE_ANSWER_MS,
  LIVE_MAX_PLAYERS,
  LIVE_MIN_PLAYERS,
  LIVE_SIZE,
  LIVE_TIME_MS,
  MAX_COUNTDOWN,
  MIN_COUNTDOWN,
  liveCoins,
  livePhase,
  liveRoom,
  liveStandings,
  LOBBY_IDLE_MS,
  roomPicks,
  type LiveAnswer,
  type LivePhase,
  type LiveRoom,
  type PlayerAnswers,
} from '@/lib/live';
import { scoreAnswer } from '@/lib/scoring';
import { todayKey, useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import {
  ApiError,
  type ClientMessage,
  type EventStatus,
  type RoomClosedReason,
  type RoomConnection,
  type RoomErrorCode,
  type RoomInfo,
  type RoomListener,
  type RoomLookup,
  type RoomPhase,
  type RoomSnapshot,
  type RoomsApi,
  type ServerMessage,
} from '../contracts';

/** A closed room is remembered this long, so a dropped player who comes back is told it closed, not "not found". */
const TOMBSTONE_MS = 10 * 60_000;
const TICK_MS = 200;
/** In a demo event, how long after one game starts the next room opens. */
const DEMO_NEXT_ROOM_MS = 20_000;

export interface Who {
  id: string;
  name: string;
}

export interface RoomServerOptions {
  /** The server's clock. Tests move it by hand. */
  now?: () => number;
  /** Run the phase clock on a timer while a connection is open. Tests turn this off and call `tick()`. */
  autoTick?: boolean;
  /** Deliver messages at once instead of on the next turn of the event loop. For tests. */
  sync?: boolean;
  /** Bots join rooms you host, and any unused code opens a bot-hosted demo room. Real rooms need people on other phones. */
  bots?: boolean;
  today?: () => string;
  random?: () => number;
  /** Who the phone's own player is. */
  me?: () => Who;
}

interface Member {
  id: string;
  name: string;
  bot: Bot | null;
  connected: boolean;
  /** Left mid-game. Kept so the phase clock does not move, but hidden and out of the standings. */
  left: boolean;
  answers: (LiveAnswer | undefined)[];
}

interface Conn {
  code: string;
  who: Who;
  listener: RoomListener;
  room: Room | null;
  memberId: string | null;
  /** Which run of the app this is, so a phone isn't told that it replaced itself. */
  instance?: string;
  /** It asked for changes to the player list and countdown on their own. */
  roster: boolean;
  /** The last snapshot it can work out, to tell it only what changed since. */
  last: RoomSnapshot | null;
  /** The server has ended this connection: nothing more is sent. */
  closing: boolean;
  /** The caller closed it: messages already queued are dropped too. */
  cancelled: boolean;
}

interface Room {
  code: string;
  gameId: string;
  createdAt: number;
  /** When the lobby's clock started, which bots' join times and a bot host's auto-start count from. Null until a demo room's first player arrives. */
  openedAt: number | null;
  lastActivity: number;
  hostId: string;
  seed: LiveRoom;
  /** Bots join this lobby on `seed`'s timings. */
  botJoin: boolean;
  members: Member[];
  kicked: Set<string>;
  conns: Set<Conn>;
  startedAt: number | null;
  /** When the host's countdown starts the game. */
  startsAt: number | null;
  sig: string;
  closed: { reason: RoomClosedReason; at: number } | null;
}

const phaseName = (p: LivePhase): RoomPhase => p.kind;

/**
 * The Live Room server, played by the phone. It speaks the real protocol (docs/social-api-contract.md §4)
 * so `useRoom` cannot tell it from a socket. It issues the codes, picks the questions, runs the phase
 * clock, scores answers (`lib/scoring.ts`, through `lib/live.ts`) and decides the ranks. Other players are
 * bots; rooms live in memory and are gone when the app restarts.
 */
export class FakeRoomServer {
  private rooms = new Map<string, Room>();
  private conns = new Set<Conn>();
  private eventNow: { on: boolean; room: Room | null; hostId: string; demo: boolean; nextAt: number | null } = { on: false, room: null, hostId: '', demo: false, nextAt: null };
  private timer: ReturnType<typeof setInterval> | null = null;
  private opts: Required<RoomServerOptions>;

  constructor(opts: RoomServerOptions = {}) {
    this.opts = {
      now: Date.now,
      autoTick: true,
      sync: false,
      bots: true,
      today: todayKey,
      random: Math.random,
      me: defaultMe,
      ...opts,
    };
  }

  // ---------- REST ----------

  async create(who: Who = this.opts.me()): Promise<RoomInfo> {
    const code = this.freeCode();
    const now = this.opts.now();
    const room = this.newRoom(code, 'host', now);
    room.hostId = who.id;
    room.members.push(humanMember(who));
    room.openedAt = now;
    this.rooms.set(code, room);
    // The next room of the event's host takes over once their last one is done.
    const { on, room: last, hostId } = this.eventNow;
    if (last) this.advance(last);
    if (on && hostId === who.id && (!last || last.closed || this.phaseOf(last)?.kind === 'final')) this.eventNow.room = room;
    return this.info(room);
  }

  async lookup(code: string, who: Who = this.opts.me()): Promise<RoomLookup> {
    if (!isRoomCode(code)) return { ok: false, reason: 'not_found' };
    const room = this.rooms.get(code) ?? this.demoRoom(code);
    if (!room) return { ok: false, reason: 'not_found' };
    this.advance(room);
    if (room.closed) return { ok: false, reason: 'closed' };
    const member = room.members.find((m) => m.id === who.id && !m.left);
    if (!member) {
      if (room.kicked.has(who.id)) return { ok: false, reason: 'closed' };
      const phase = this.phaseOf(room);
      if (phase?.kind === 'final') return { ok: false, reason: 'closed' };
      if (room.startedAt !== null) return { ok: false, reason: 'started' };
      if (this.active(room).length >= LIVE_MAX_PLAYERS) return { ok: false, reason: 'full' };
    }
    return { ok: true, room: this.info(room) };
  }

  async event(who: Who = this.opts.me()): Promise<EventStatus> {
    const ev = this.eventNow;
    if (ev.on && ev.demo) this.demoNextRoom();
    if (ev.room) this.advance(ev.room);
    const room = ev.on && ev.room && !ev.room.closed ? ev.room : null;
    if (!room) return { on: ev.on, room: null, canJoin: false };
    const info = this.info(room);
    return { on: true, room: info, canJoin: info.phase !== 'final' && (await this.lookup(room.code, who)).ok };
  }

  /** Make an open room the event room, as an admin does in the portal. False when it is closed or over. */
  markEvent(code: string): boolean {
    const room = this.rooms.get(code);
    if (room) this.advance(room);
    if (!room || room.closed || this.phaseOf(room)?.kind === 'final') return false;
    this.eventNow = { on: true, room, hostId: room.hostId, demo: false, nextAt: null };
    return true;
  }

  get eventOn(): boolean {
    return this.eventNow.on;
  }

  endEvent(): void {
    this.eventNow = { on: false, room: null, hostId: '', demo: false, nextAt: null };
  }

  /** An event hosted by bots: a new room opens a while after each game starts. Returns whether it is on now. */
  demoToggleEvent(): boolean {
    if (this.eventNow.on) this.endEvent();
    else {
      this.eventNow = { on: true, room: null, hostId: '', demo: true, nextAt: null };
      this.demoNextRoom();
    }
    return this.eventNow.on;
  }

  private demoNextRoom(): void {
    const ev = this.eventNow;
    const now = this.opts.now();
    if (ev.room) this.advance(ev.room);
    if (ev.room && !ev.room.closed && ev.room.startedAt === null) return;
    if (ev.room && ev.nextAt === null) ev.nextAt = now + DEMO_NEXT_ROOM_MS;
    if (ev.nextAt !== null && now < ev.nextAt) return;
    ev.room = this.demoRoom(this.freeCode());
    ev.nextAt = null;
  }

  // ---------- Socket ----------

  connect(code: string, listener: RoomListener, who: Who = this.opts.me()): RoomConnection {
    const conn: Conn = { code, who, listener, room: null, memberId: null, roster: false, last: null, closing: false, cancelled: false };
    this.conns.add(conn);
    this.ensureTimer();
    this.later(() => !conn.cancelled && conn.listener.onOpen?.());
    return {
      send: (message) => this.handle(conn, message),
      close: () => {
        // Like a socket the caller closed: no more events, and the player stays in the room as disconnected.
        if (conn.closing) return;
        conn.cancelled = true;
        conn.closing = true;
        this.disconnect(conn);
      },
    };
  }

  /** Move the phase clock on and tell everyone what changed. The app calls this on a timer; tests call it by hand. */
  tick(): void {
    const now = this.opts.now();
    for (const [code, room] of this.rooms) {
      this.advance(room);
      if (room.closed && now - room.closed.at >= TOMBSTONE_MS) this.rooms.delete(code);
    }
    if (this.conns.size === 0) this.stopTimer();
  }

  // ---------- Staff and demo controls ----------

  /** Close a room the way an admin would. Everyone in it is told. */
  adminClose(code: string, reason: RoomClosedReason = 'admin'): boolean {
    const room = this.rooms.get(code);
    if (!room || room.closed) return false;
    this.close(room, reason);
    return true;
  }

  /** Remove a player the way an admin would. */
  adminKick(code: string, playerId: string): boolean {
    const room = this.rooms.get(code);
    if (!room || room.closed) return false;
    return this.removeAndKick(room, playerId, 'admin');
  }

  /** Cut every connection without warning, so the app has to reconnect and resume. */
  demoDrop(): void {
    for (const conn of [...this.conns]) {
      if (conn.closing) continue;
      conn.closing = true;
      if (conn.room && conn.memberId) {
        const member = conn.room.members.find((m) => m.id === conn.memberId);
        if (member) member.connected = false;
      }
      this.detach(conn);
      this.later(() => !conn.cancelled && conn.listener.onClose({ clean: false }));
    }
    for (const room of this.rooms.values()) if (!room.closed) this.broadcast(room);
  }

  /** The codes of the rooms that are open, for tests. */
  openCodes(): string[] {
    return [...this.rooms.values()].filter((r) => !r.closed).map((r) => r.code);
  }

  // ---------- Rooms ----------

  private freeCode(): string {
    for (let tries = 0; tries < 200; tries++) {
      const code = String(1000 + Math.floor(this.opts.random() * 9000));
      if (!this.rooms.has(code)) return code;
    }
    for (let n = 1000; n <= 9999; n++) if (!this.rooms.has(String(n))) return String(n);
    throw new ApiError(503, 'no_codes', 'Every room code is in use. Try again in a moment.');
  }

  private newRoom(code: string, mode: 'host' | 'join', now: number): Room {
    return {
      code,
      gameId: `${code}-${now.toString(36)}`,
      createdAt: now,
      openedAt: null,
      lastActivity: now,
      hostId: '',
      seed: liveRoom(code, mode, this.opts.today()),
      botJoin: this.opts.bots,
      members: [],
      kicked: new Set(),
      conns: new Set(),
      startedAt: null,
      startsAt: null,
      sig: '',
      closed: null,
    };
  }

  /** An unused code opens a room hosted by a bot, which starts on its own once everyone is in. */
  private demoRoom(code: string): Room | null {
    if (!this.opts.bots || !isRoomCode(code) || Number(code) < 1000) return null;
    const room = this.newRoom(code, 'join', this.opts.now());
    const host = room.seed.host;
    if (!host) return null;
    room.hostId = host.id;
    room.members.push(botMember(host));
    this.rooms.set(code, room);
    return room;
  }

  private active(room: Room): Member[] {
    return room.members.filter((m) => !m.left);
  }

  private info(room: Room): RoomInfo {
    const host = room.members.find((m) => m.id === room.hostId);
    const phase = this.phaseOf(room);
    return {
      code: room.code,
      hostName: host?.name ?? '',
      players: this.active(room).length,
      maxPlayers: LIVE_MAX_PLAYERS,
      phase: phase ? phaseName(phase) : 'lobby',
    };
  }

  private answersOf(members: readonly Member[]): PlayerAnswers[] {
    return members.map((m) => ({ id: m.id, name: m.name, answers: m.answers }));
  }

  private phaseOf(room: Room, now = this.opts.now()): LivePhase | null {
    if (room.startedAt === null) return null;
    return livePhase(room.seed.questions.length, room.startedAt, this.answersOf(room.members), now);
  }

  // ---------- The clock ----------

  /** Bring a room up to date: bots joining, an automatic start, phase changes, expiry. Broadcasts what changed. */
  private advance(room: Room, broadcast = true): void {
    if (room.closed) return;
    const now = this.opts.now();
    let changed = false;

    if (room.startedAt === null) {
      if (room.openedAt !== null && room.botJoin) {
        const since = now - room.openedAt;
        for (const p of room.seed.players) {
          if (p.joinAtMs > since || room.members.some((m) => m.id === p.bot.id)) continue;
          if (this.active(room).length >= LIVE_MAX_PLAYERS) break;
          room.members.push(botMember(p.bot));
          changed = true;
        }
        // A bot host starts the game once everyone is in, and only if a person is there to play.
        const autoStartAt = room.seed.autoStartMs === null ? null : room.openedAt + room.seed.autoStartMs;
        if (autoStartAt !== null && now >= autoStartAt && this.active(room).some((m) => !m.bot)) {
          this.begin(room, now);
          changed = true;
        }
      }
      if (room.startedAt === null && room.startsAt !== null && now >= room.startsAt) {
        changed = true;
        if (this.active(room).length >= LIVE_MIN_PLAYERS) this.begin(room, now);
        else {
          room.startsAt = null;
          for (const c of room.conns) if (c.memberId === room.hostId) this.send(c, { type: 'error', code: 'need_players', message: 'Wait for another player to join.' });
        }
      }
      if (room.startedAt === null && now - room.lastActivity >= LOBBY_IDLE_MS) return this.close(room, 'expired');
    }

    if (room.startedAt !== null) {
      const phase = this.phaseOf(room, now)!;
      if (phase.kind === 'final' && now >= phase.start + FINAL_LINGER_MS) return this.close(room, 'expired');
      const sig = this.signature(room, phase, now);
      if (sig !== room.sig) {
        room.sig = sig;
        changed = true;
      }
    }
    if (changed && broadcast) this.broadcast(room);
  }

  /** What the room looks like to everyone: the phase, and who has answered. A change means a new snapshot. */
  private signature(room: Room, phase: LivePhase, now: number): string {
    if (phase.kind === 'final') return 'final';
    let sig = `${phase.kind}${phase.index}`;
    if (phase.kind === 'question') {
      const elapsed = now - phase.start;
      sig += ':' + this.active(room).filter((m) => (m.answers[phase.index]?.atMs ?? Infinity) <= elapsed).map((m) => m.id).join(',');
    }
    return sig;
  }

  /** Start the game: freeze who is in, and work out every bot's answers. */
  private begin(room: Room, now: number): void {
    room.startedAt = now;
    room.startsAt = null;
    room.lastActivity = now;
    const total = room.seed.questions.length;
    for (const m of room.members) {
      if (m.bot) m.answers = Array.from({ length: total }, (_, i) => botLiveAnswer(room.seed, m.bot!, i));
    }
    room.sig = '';
  }

  // ---------- Messages ----------

  private handle(conn: Conn, message: ClientMessage): void {
    if (conn.closing) return;
    if (message.type === 'ping') return this.send(conn, { type: 'pong', id: message.id, serverNow: this.opts.now() });
    if (message.type === 'join') {
      conn.instance = message.instance;
      conn.roster = message.roster === true;
      conn.last = null; // joining is always answered with a whole snapshot
      return this.join(conn);
    }
    const room = conn.room;
    if (!room || !conn.memberId) return;
    this.advance(room);
    if (room.closed) return;
    switch (message.type) {
      case 'start':
        return this.start(conn, room);
      case 'countdown':
        return this.countdown(conn, room, message.seconds);
      case 'answer':
        return this.answer(conn, room, message);
      case 'kick':
        return this.kick(conn, room, message.playerId);
      case 'leave':
        return this.leave(conn, room);
    }
  }

  private join(conn: Conn): void {
    const room = this.rooms.get(conn.code) ?? (isRoomCode(conn.code) ? this.demoRoom(conn.code) : null);
    if (!room) return this.refuse(conn, 'room_not_found', 'That room does not exist.');
    this.advance(room);
    if (room.closed) return this.end(conn, { type: 'closed', reason: room.closed.reason });
    const { who } = conn;
    if (room.kicked.has(who.id)) return this.refuse(conn, 'kicked', 'You were removed from this room.');

    let member = room.members.find((m) => m.id === who.id && !m.left);
    if (!member) {
      if (room.startedAt !== null) return this.refuse(conn, 'room_started', 'The game has already started.');
      if (this.active(room).length >= LIVE_MAX_PLAYERS) return this.refuse(conn, 'room_full', 'This room is full.');
      member = humanMember(who);
      room.members.push(member);
    } else {
      // A player coming back on a new connection takes over from the old one.
      for (const old of room.conns) {
        if (old.memberId === member.id && old !== conn) {
          // Another phone is told, so that it stops reconnecting. The same one coming back is not.
          const same = !!conn.instance && conn.instance === old.instance;
          this.end(old, same ? null : { type: 'closed', reason: 'replaced' });
        }
      }
    }
    member.connected = true;
    member.name = who.name;
    conn.room = room;
    conn.memberId = member.id;
    room.conns.add(conn);
    room.lastActivity = this.opts.now();
    // The first player into a demo room starts its clock.
    if (room.openedAt === null) room.openedAt = this.opts.now();
    this.advance(room, false);
    this.broadcast(room);
  }

  private start(conn: Conn, room: Room): void {
    if (conn.memberId !== room.hostId) return this.send(conn, { type: 'error', code: 'not_host', message: 'Only the host can start the game.' });
    if (room.startedAt !== null) return;
    if (this.active(room).length < LIVE_MIN_PLAYERS) return this.send(conn, { type: 'error', code: 'need_players', message: 'Wait for another player to join.' });
    this.begin(room, this.opts.now());
    this.advance(room, false);
    this.broadcast(room);
  }

  private countdown(conn: Conn, room: Room, seconds: number): void {
    if (conn.memberId !== room.hostId) return this.send(conn, { type: 'error', code: 'not_host', message: 'Only the host can set the countdown.' });
    if (room.startedAt !== null) return;
    if (seconds !== 0 && !(Number.isInteger(seconds) && seconds >= MIN_COUNTDOWN && seconds <= MAX_COUNTDOWN)) {
      return this.send(conn, { type: 'error', code: 'bad_message', message: 'That countdown is not valid.' });
    }
    const now = this.opts.now();
    if (seconds !== 0) room.lastActivity = now;
    room.startsAt = seconds === 0 ? null : now + seconds * 1000;
    this.broadcast(room);
  }

  private answer(conn: Conn, room: Room, m: Extract<ClientMessage, { type: 'answer' }>): void {
    const member = room.members.find((x) => x.id === conn.memberId)!;
    const total = room.seed.questions.length;
    const valid = Number.isInteger(m.index) && m.index >= 0 && m.index < total && Number.isInteger(m.pick) && m.pick >= 0 && m.pick < 4;
    if (!valid || room.startedAt === null) return this.send(conn, { type: 'error', code: 'bad_answer', message: 'That answer is not valid.' });
    const now = this.opts.now();
    const phase = this.phaseOf(room, now)!;
    if (phase.kind !== 'question' || phase.index !== m.index) return this.send(conn, { type: 'error', code: 'too_late', message: 'That question is over.' });
    if (member.answers[m.index]) return this.send(conn, { type: 'error', code: 'already_answered', message: 'You already answered.' });
    const elapsed = now - phase.start;
    // The question is waiting for late answers, and this one was tapped after time.
    if (elapsed > LIVE_TIME_MS && !(m.clientMs >= 0 && m.clientMs <= LIVE_TIME_MS)) return this.send(conn, { type: 'error', code: 'too_late', message: 'That question is over.' });
    member.answers[m.index] = {
      pick: m.pick,
      atMs: elapsed,
      points: scoreAnswer(m.pick === 0, answerMs(m.clientMs, elapsed)),
    };
    this.advance(room, false);
    this.broadcast(room);
  }

  private kick(conn: Conn, room: Room, playerId: string): void {
    if (conn.memberId !== room.hostId) return this.send(conn, { type: 'error', code: 'not_host', message: 'Only the host can remove players.' });
    if (room.startedAt !== null) return this.send(conn, { type: 'error', code: 'room_started', message: 'Players cannot be removed once the game has started.' });
    if (playerId === room.hostId) return;
    this.removeAndKick(room, playerId, 'host');
  }

  private removeAndKick(room: Room, playerId: string, by: 'host' | 'admin'): boolean {
    const member = room.members.find((m) => m.id === playerId && !m.left);
    if (!member || (playerId === room.hostId && by === 'host')) return false;
    room.kicked.add(playerId);
    this.drop(room, member);
    for (const conn of [...room.conns]) if (conn.memberId === playerId) this.end(conn, { type: 'kicked', by });
    this.afterRemoval(room);
    return true;
  }

  private leave(conn: Conn, room: Room): void {
    const member = room.members.find((m) => m.id === conn.memberId)!;
    const phase = this.phaseOf(room);
    if (room.startedAt === null && member.id === room.hostId) return this.close(room, 'host_left');
    if (phase?.kind === 'final') {
      // The game is over: leaving is just disconnecting.
      member.connected = false;
      this.detach(conn);
      conn.closing = true;
      this.later(() => !conn.cancelled && conn.listener.onClose({ clean: true }));
      return this.broadcast(room);
    }
    this.drop(room, member);
    this.end(conn, null);
    this.afterRemoval(room);
  }

  /** Take a player out of the room. Mid-game they stay on record as answered, so the phase clock does not shift. */
  private drop(room: Room, member: Member): void {
    room.lastActivity = this.opts.now();
    if (room.startedAt === null) {
      room.members = room.members.filter((m) => m !== member);
      return;
    }
    const phase = this.phaseOf(room)!;
    if (phase.kind !== 'final') {
      const from = phase.kind === 'question' ? phase.index : phase.index + 1;
      const elapsed = Math.min(this.opts.now() - phase.start, LIVE_TIME_MS + LATE_ANSWER_MS);
      for (let i = from; i < room.seed.questions.length; i++) {
        member.answers[i] ??= { pick: null, atMs: phase.kind === 'question' && i === phase.index ? elapsed : 0, points: 0 };
      }
    }
    member.left = true;
    member.connected = false;
  }

  private afterRemoval(room: Room): void {
    if (room.startedAt !== null && !this.active(room).some((m) => !m.bot)) return this.close(room, 'expired');
    this.advance(room, false);
    this.broadcast(room);
  }

  private close(room: Room, reason: RoomClosedReason): void {
    if (room.closed) return;
    room.closed = { reason, at: this.opts.now() };
    // Staff closed it, so the event doesn't follow this host any more.
    if (reason === 'admin' && this.eventNow.room === room) this.eventNow.hostId = '';
    for (const conn of [...room.conns]) this.end(conn, { type: 'closed', reason });
  }

  // ---------- Sending ----------

  private later(fn: () => void): void {
    if (this.opts.sync) fn();
    else setTimeout(fn, 0);
  }

  private send(conn: Conn, message: ServerMessage): void {
    if (conn.closing) return;
    this.later(() => !conn.cancelled && conn.listener.onMessage(message));
  }

  private refuse(conn: Conn, code: RoomErrorCode, message: string): void {
    this.end(conn, { type: 'error', code, message });
  }

  /** Send a last message (if any) and end the connection on purpose. */
  private end(conn: Conn, last: ServerMessage | null): void {
    if (conn.closing) return;
    if (last) this.send(conn, last);
    conn.closing = true;
    this.detach(conn);
    this.later(() => !conn.cancelled && conn.listener.onClose({ clean: true }));
  }

  /** A connection went away without the player leaving: they keep their place, shown as away. */
  private disconnect(conn: Conn): void {
    const room = conn.room;
    const member = room?.members.find((m) => m.id === conn.memberId);
    this.detach(conn);
    if (room && member && !member.left && !room.closed) {
      member.connected = room.conns.size > 0 && [...room.conns].some((c) => c.memberId === member.id);
      this.broadcast(room);
    }
  }

  private detach(conn: Conn): void {
    conn.room?.conns.delete(conn);
    this.conns.delete(conn);
  }

  private broadcast(room: Room): void {
    for (const conn of room.conns) {
      if (!conn.memberId) continue;
      const next = this.snapshot(room, conn.memberId);
      const changes = conn.roster && conn.last ? changesSince(conn.last, next) : null;
      conn.last = next;
      for (const m of changes ?? [next]) this.send(conn, m);
    }
  }

  // ---------- Snapshots ----------

  private snapshot(room: Room, memberId: string): RoomSnapshot {
    const now = this.opts.now();
    const total = room.seed.questions.length;
    const phase = this.phaseOf(room, now);
    const visible = this.active(room);
    const mine = room.members.find((m) => m.id === memberId)!;

    const kind: RoomPhase = phase ? phaseName(phase) : 'lobby';
    const index = !phase ? -1 : phase.kind === 'final' ? total - 1 : phase.index;
    const elapsed = phase ? now - phase.start : 0;
    const pq = phase && phase.kind !== 'final' ? room.seed.questions[phase.index] : null;

    const players = visible.map((m) => {
      const a = index >= 0 ? m.answers[index] : undefined;
      const answered = !!a && (kind !== 'question' || a.atMs <= elapsed);
      return { id: m.id, name: m.name, host: m.id === room.hostId, connected: m.bot ? true : m.connected, answered };
    });

    const yours: RoomSnapshot['yours'] = [];
    for (let i = 0; i <= index; i++) {
      const a = mine.answers[i];
      // Points for the question in progress stay hidden until the reveal.
      yours.push(a ? { pick: a.pick, points: kind === 'question' && i === index ? null : a.points } : null);
    }

    const answers = this.answersOf(visible);
    const standings = kind === 'final' ? liveStandings(answers, index) : null;
    const me = standings?.find((r) => r.id === memberId);

    return {
      type: 'state',
      code: room.code,
      gameId: room.gameId,
      you: memberId,
      hostId: room.hostId,
      maxPlayers: LIVE_MAX_PLAYERS,
      phase: kind,
      index,
      total,
      question: pq ? { id: pq.question.id, order: pq.order } : null,
      startedAtServer: phase ? phase.start : room.createdAt,
      startsAtServer: phase ? null : this.startsAt(room),
      endsAtServer: phase && phase.kind !== 'final' ? phase.end : null,
      serverNow: now,
      players,
      yours,
      standings,
      picks: kind === 'reveal' ? roomPicks(answers, index) : null,
      coins: kind === 'final' && me ? liveCoins(me.correct, me.rank) : null,
    };
  }

  /** A bot host starts on its own, so its room shows a countdown too. */
  private startsAt(room: Room): number | null {
    if (room.startsAt !== null) return room.startsAt;
    return room.openedAt === null || room.seed.autoStartMs === null ? null : room.openedAt + room.seed.autoStartMs;
  }

  private ensureTimer(): void {
    if (!this.opts.autoTick || this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/**
 * What to tell a phone that has `last`: only the players and countdown that changed, or null when anything else
 * did, such as the phase or its own answer, and it needs the whole snapshot.
 */
function changesSince(last: RoomSnapshot, next: RoomSnapshot): ServerMessage[] | null {
  const rest = (s: RoomSnapshot) => JSON.stringify({ ...s, players: null, serverNow: 0, startsAtServer: null });
  if (rest(last) !== rest(next)) return null;
  const out: ServerMessage[] = [];
  const before = new Map(last.players.map((p) => [p.id, JSON.stringify(p)]));
  const now = new Set(next.players.map((p) => p.id));
  const set = next.players.filter((p) => before.get(p.id) !== JSON.stringify(p));
  const left = last.players.filter((p) => !now.has(p.id)).map((p) => p.id);
  if (set.length + left.length > 0) out.push({ type: 'players', set, left });
  if (last.startsAtServer !== next.startsAtServer) out.push({ type: 'countdown', startsAtServer: next.startsAtServer ?? null, serverNow: next.serverNow });
  return out;
}

function humanMember(who: Who): Member {
  return { id: who.id, name: who.name, bot: null, connected: false, left: false, answers: [] };
}

function botMember(bot: Bot): Member {
  return { id: bot.id, name: bot.name, bot, connected: true, left: false, answers: [] };
}

function defaultMe(): Who {
  const game = useGame.getState();
  return { id: useSocial.getState().profileId, name: game.profile?.name ?? translate(game.language, 'ranks.you') };
}

/** The phone's own room server. Everything the app does with rooms goes through `localRooms`. */
export const roomServer = new FakeRoomServer();

export const localRooms: RoomsApi = {
  create: () => roomServer.create(),
  // On this phone anyone can host, with nothing to choose.
  options: async () => ({ canCreate: true, canChoose: false, minPlayers: LIVE_MIN_PLAYERS, maxPlayers: LIVE_MAX_PLAYERS, questions: LIVE_SIZE, pools: [], categories: [] }),
  poolCount: async () => ({ total: 0, left: 0 }), // there are no pools on this phone
  lookup: (code) => roomServer.lookup(code),
  event: () => roomServer.event(),
  connect: (code, listener) => roomServer.connect(code, listener),
};

/** Cut the phone's connections to the room, to see the reconnect banner and resume. */
export function demoDropRooms(): void {
  roomServer.demoDrop();
}

/** Close whatever room the phone is in, as an admin would. */
export function demoCloseRooms(): void {
  for (const code of roomServer.openCodes()) roomServer.adminClose(code, 'admin');
}

/** Start or end an event hosted by bots, to try the event link and the waiting screen. Returns whether it is on. */
export const demoToggleEvent = (): boolean => roomServer.demoToggleEvent();

export const demoEventOn = (): boolean => roomServer.eventOn;
