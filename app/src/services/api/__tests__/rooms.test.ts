import {
  FINAL_LINGER_MS,
  LATE_ANSWER_MS,
  LATENCY_ALLOWANCE_MS,
  LIVE_MAX_PLAYERS,
  LIVE_SIZE,
  LIVE_TIME_MS,
  liveCoins,
  LOBBY_IDLE_MS,
  REVEAL_MS,
} from '@/lib/live';
import { seeded } from '@/lib/rng';
import { initialRoomState, reduceRoom, type RoomState } from '@/lib/roomClient';
import { scoreAnswer } from '@/lib/scoring';
import type { RoomSnapshot, ServerMessage } from '../contracts';
import { FakeRoomServer, type Who } from '../local/roomServer';

// The room server imports the stores, which save through AsyncStorage.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const HOST: Who = { id: 'host-1', name: 'Hana' };
const GUEST: Who = { id: 'guest-1', name: 'Abel' };
const T0 = 1_800_000_000_000;
/** A question someone never answers, and its reveal. */
const ROUND = LIVE_TIME_MS + LATE_ANSWER_MS + REVEAL_MS;

function setup(over: ConstructorParameters<typeof FakeRoomServer>[0] = {}) {
  const clock = { t: T0 };
  const server = new FakeRoomServer({
    now: () => clock.t,
    autoTick: false,
    sync: true,
    bots: false,
    today: () => '2026-11-14',
    random: seeded('rooms-test'),
    me: () => HOST,
    ...over,
  });
  const step = (ms: number) => {
    clock.t += ms;
    server.tick();
  };
  return { server, clock, step };
}

type Server = FakeRoomServer;

/** A connected player who records everything the server says. */
function join(server: Server, code: string, who: Who, instance?: string) {
  const messages: ServerMessage[] = [];
  const state = { closed: null as { clean: boolean } | null };
  const conn = server.connect(code, { onMessage: (m) => messages.push(m), onClose: (c) => (state.closed = c) }, who);
  conn.send({ type: 'join', instance });
  return {
    conn,
    messages,
    get closed() {
      return state.closed;
    },
    /** The newest snapshot. */
    get snap(): RoomSnapshot {
      const all = messages.filter((m): m is RoomSnapshot => m.type === 'state');
      return all[all.length - 1];
    },
    errors: () => messages.flatMap((m) => (m.type === 'error' ? [m.code] : [])),
    answer: (index: number, pick: number, clientMs: number) => conn.send({ type: 'answer', index, pick, clientMs }),
  };
}

type Player = ReturnType<typeof join>;

/** A started two-person game: the host and a guest, in question 1. */
async function startedGame(over: ConstructorParameters<typeof FakeRoomServer>[0] = {}) {
  const env = setup(over);
  const room = await env.server.create(HOST);
  const host = join(env.server, room.code, HOST);
  const guest = join(env.server, room.code, GUEST);
  host.conn.send({ type: 'start' });
  return { ...env, code: room.code, host, guest };
}

/** Play on with `answerer` choosing a pick for each question, stepping the clock until the room ends or `limit` ms pass. */
function playOn(env: { step: (ms: number) => void }, players: Player[], answerer: (p: Player, index: number) => number | null, limit = LIVE_SIZE * ROUND + 5000) {
  const done = new Set<string>();
  for (let waited = 0; waited < limit; waited += 250) {
    for (const p of players) {
      const s = p.snap;
      if (s?.phase !== 'question') continue;
      const key = `${players.indexOf(p)}:${s.gameId}:${s.index}`;
      if (done.has(key)) continue;
      done.add(key);
      const pick = answerer(p, s.index);
      if (pick !== null) p.answer(s.index, pick, 1000);
    }
    if (players.every((p) => p.snap?.phase === 'final')) return;
    env.step(250);
  }
}

describe('room codes and the lobby', () => {
  it('issues unique 4-digit codes from 1000 up, and a code nobody holds is not found', async () => {
    const { server } = setup();
    const codes = new Set<string>();
    for (let i = 0; i < 60; i++) codes.add((await server.create(HOST)).code);
    expect(codes.size).toBe(60);
    for (const c of codes) {
      expect(c).toMatch(/^\d{4}$/);
      expect(Number(c)).toBeGreaterThanOrEqual(1000);
    }
    expect(await server.lookup('1000x')).toEqual({ ok: false, reason: 'not_found' });
    const free = ['1234', '5678', '9999'].find((c) => !codes.has(c))!;
    expect(await server.lookup(free)).toEqual({ ok: false, reason: 'not_found' });
    expect(await server.lookup('0999')).toEqual({ ok: false, reason: 'not_found' });
  });

  it('shows the host and the players in the lobby, and tells a joiner about the room', async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    expect(room).toMatchObject({ hostName: 'Hana', players: 1, maxPlayers: LIVE_MAX_PLAYERS, phase: 'lobby' });
    const guest = join(server, room.code, GUEST);
    expect(guest.snap).toMatchObject({ phase: 'lobby', index: -1, you: GUEST.id, hostId: HOST.id, question: null, standings: null, picks: null, coins: null });
    expect(guest.snap.players.map((p) => [p.name, p.host])).toEqual([['Hana', true], ['Abel', false]]);
    expect(await server.lookup(room.code, GUEST)).toMatchObject({ ok: true, room: { players: 2 } });
  });

  it(`refuses player ${LIVE_MAX_PLAYERS + 1} with room_full`, async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    join(server, room.code, HOST);
    for (let i = 1; i < LIVE_MAX_PLAYERS; i++) join(server, room.code, { id: `p${i}`, name: `P${i}` });
    expect(await server.lookup(room.code, { id: 'late', name: 'Late' })).toEqual({ ok: false, reason: 'full' });
    const late = join(server, room.code, { id: 'late', name: 'Late' });
    expect(late.errors()).toEqual(['room_full']);
    expect(late.closed).toEqual({ clean: true });
    // Someone already in is not turned away.
    expect(join(server, room.code, { id: 'p3', name: 'P3' }).snap.players).toHaveLength(LIVE_MAX_PLAYERS);
  });

  it('lets only the host start, and only with another player', async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    host.conn.send({ type: 'start' });
    expect(host.errors()).toEqual(['need_players']);
    const guest = join(server, room.code, GUEST);
    guest.conn.send({ type: 'start' });
    expect(guest.errors()).toEqual(['not_host']);
    expect(host.snap.phase).toBe('lobby');
    host.conn.send({ type: 'start' });
    expect(host.snap).toMatchObject({ phase: 'question', index: 0 });
    expect(guest.snap).toMatchObject({ phase: 'question', index: 0 });
  });

  it('kicks a player from the lobby: host only, and the player cannot come back', async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    const guest = join(server, room.code, GUEST);
    const third = join(server, room.code, { id: 'third', name: 'Sara' });
    third.conn.send({ type: 'kick', playerId: GUEST.id });
    expect(third.errors()).toEqual(['not_host']);

    host.conn.send({ type: 'kick', playerId: GUEST.id });
    expect(guest.messages.some((m) => m.type === 'kicked' && m.by === 'host')).toBe(true);
    expect(guest.closed).toEqual({ clean: true });
    expect(host.snap.players.map((p) => p.id)).toEqual([HOST.id, 'third']);
    expect(join(server, room.code, GUEST).errors()).toEqual(['kicked']);
    expect(await server.lookup(room.code, GUEST)).toEqual({ ok: false, reason: 'closed' });

    host.conn.send({ type: 'start' });
    host.conn.send({ type: 'kick', playerId: 'third' });
    expect(host.errors()).toContain('room_started');
    expect(host.snap.players).toHaveLength(2);
  });

  it('closes the room for everyone when the host leaves the lobby, but not when a guest does', async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    const guest = join(server, room.code, GUEST);
    const third = join(server, room.code, { id: 'third', name: 'Sara' });
    third.conn.send({ type: 'leave' });
    expect(third.closed).toEqual({ clean: true });
    expect(host.snap.players).toHaveLength(2);

    host.conn.send({ type: 'leave' });
    expect(guest.messages).toContainEqual({ type: 'closed', reason: 'host_left' });
    expect(guest.closed).toEqual({ clean: true });
    expect(await server.lookup(room.code, GUEST)).toEqual({ ok: false, reason: 'closed' });
    expect(join(server, room.code, GUEST).messages).toContainEqual({ type: 'closed', reason: 'host_left' });
  });

  it('closes an admin-closed room for everyone, and an admin kick removes one player', async () => {
    const { server } = setup();
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    const guest = join(server, room.code, GUEST);
    expect(server.adminKick(room.code, GUEST.id)).toBe(true);
    expect(guest.messages).toContainEqual({ type: 'kicked', by: 'admin' });
    expect(host.snap.players).toHaveLength(1);

    const back = join(server, room.code, { id: 'other', name: 'Sara' });
    expect(server.adminClose(room.code)).toBe(true);
    for (const p of [host, back]) {
      expect(p.messages).toContainEqual({ type: 'closed', reason: 'admin' });
      expect(p.closed).toEqual({ clean: true });
    }
    expect(server.adminClose(room.code)).toBe(false);
  });

  it('expires a lobby nobody starts, and forgets a closed room after a while', async () => {
    const { server, step } = setup();
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    step(LOBBY_IDLE_MS + 1);
    expect(host.messages).toContainEqual({ type: 'closed', reason: 'expired' });
    expect(await server.lookup(room.code)).toEqual({ ok: false, reason: 'closed' });
    step(11 * 60_000);
    expect(await server.lookup(room.code)).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('a game', () => {
  it('starts everyone on question 1, with the server picking the questions and the order', async () => {
    const { host, guest } = await startedGame();
    expect(host.snap).toMatchObject({ phase: 'question', index: 0, total: LIVE_SIZE, picks: null, standings: null, coins: null });
    expect(host.snap.question).toEqual(guest.snap.question);
    expect([...host.snap.question!.order].sort()).toEqual([0, 1, 2, 3]);
    expect(host.snap.endsAtServer! - host.snap.startedAtServer).toBe(LIVE_TIME_MS);
    expect(host.snap.serverNow).toBe(T0);
  });

  it('refuses a new player once it has started, but lets a player who was in resume', async () => {
    const { server, code, host, guest, step } = await startedGame();
    step(2000);
    expect(await server.lookup(code, { id: 'late', name: 'Late' })).toEqual({ ok: false, reason: 'started' });
    const late = join(server, code, { id: 'late', name: 'Late' });
    expect(late.errors()).toEqual(['room_started']);

    guest.conn.close(); // the phone loses signal
    expect(host.snap.players.find((p) => p.id === GUEST.id)?.connected).toBe(false);
    const back = join(server, code, GUEST);
    expect(back.snap).toMatchObject({ phase: 'question', index: 0, you: GUEST.id });
    expect(back.snap.serverNow).toBe(T0 + 2000);
    expect(host.snap.players.find((p) => p.id === GUEST.id)?.connected).toBe(true);
  });

  it('cuts every connection uncleanly on demoDrop, and the same player can resume', async () => {
    const { server, code, host, guest } = await startedGame();
    server.demoDrop();
    expect(host.closed).toEqual({ clean: false });
    expect(guest.closed).toEqual({ clean: false });
    const back = join(server, code, HOST);
    expect(back.snap).toMatchObject({ phase: 'question', index: 0, you: HOST.id });
  });

  it('scores on the server: the speed bonus uses the phone’s time only within the latency allowance', async () => {
    const { host, guest, step } = await startedGame();
    step(5000);
    host.answer(0, 0, 4800); // honest: 200 ms of network
    guest.answer(0, 0, 0); // claims it answered instantly
    // Both answered, so the question ends and the reveal shows the points.
    expect(host.snap.phase).toBe('reveal');
    expect(host.snap.yours[0]).toEqual({ pick: 0, points: scoreAnswer(true, 4800) });
    expect(guest.snap.yours[0]).toEqual({ pick: 0, points: scoreAnswer(true, 5000 - LATENCY_ALLOWANCE_MS) });
  });

  it('gives nothing for a wrong answer, and refuses a bad, a repeated or a late answer', async () => {
    const { host, guest, step } = await startedGame();
    step(1000);
    host.answer(0, 2, 900);
    expect(host.snap.yours[0]?.pick).toBe(2);
    host.answer(0, 0, 900);
    expect(host.errors()).toEqual(['already_answered']);
    expect(host.snap.yours[0]?.pick).toBe(2); // the first answer stands

    guest.answer(0, 7, 900);
    guest.answer(0, 1.5, 900);
    guest.answer(99, 0, 900);
    guest.answer(-1, 0, 900);
    expect(guest.errors()).toEqual(['bad_answer', 'bad_answer', 'bad_answer', 'bad_answer']);

    step(LIVE_TIME_MS + LATE_ANSWER_MS); // the question is over
    guest.answer(0, 0, 900);
    expect(guest.errors().pop()).toBe('too_late');
    expect(guest.snap.yours[0]).toBeNull();
    guest.answer(1, 0, 900); // next question has not started
    expect(guest.errors().pop()).toBe('too_late');
  });

  it('keeps other players’ picks and points secret during the question, and only shows who has answered', async () => {
    const { host, guest, step } = await startedGame();
    step(1000);
    host.answer(0, 0, 900);
    expect(guest.snap.phase).toBe('question');
    const seen = guest.snap.players.find((p) => p.id === HOST.id)!;
    expect(seen).toEqual({ id: HOST.id, name: 'Hana', host: true, connected: true, answered: true });
    expect(guest.snap.yours).toEqual([null]);
    expect(guest.snap.picks).toBeNull();
    expect(host.snap.yours[0]).toEqual({ pick: 0, points: null }); // even your own points wait for the reveal
    expect(JSON.stringify(guest.snap)).not.toContain('"pick":0');
  });

  it('ends a question as soon as everyone has answered, and runs the full time while anyone has not', async () => {
    const { host, guest, step } = await startedGame();
    step(2000);
    host.answer(0, 0, 1900);
    step(3000);
    expect(host.snap.phase).toBe('question'); // the guest is still thinking
    guest.answer(0, 1, 4900);
    expect(guest.snap).toMatchObject({ phase: 'reveal', index: 0, picks: [50, 50, 0, 0] });
    expect(guest.snap.endsAtServer! - guest.snap.startedAtServer).toBe(REVEAL_MS);
  });

  it('waits for an answer tapped in time that arrives late, revealing nothing meanwhile', async () => {
    const { host, guest, step } = await startedGame();
    host.answer(0, 0, 0);
    step(LIVE_TIME_MS + 1000);
    for (const p of [host, guest]) expect(p.snap).toMatchObject({ phase: 'question', index: 0, picks: null });
    expect(host.snap.yours[0]).toEqual({ pick: 0, points: null });
    expect(host.snap.endsAtServer! - host.snap.startedAtServer).toBe(LIVE_TIME_MS);
    guest.answer(0, 0, LIVE_TIME_MS + 1); // tapped after time
    expect(guest.errors()).toEqual(['too_late']);
    guest.answer(0, 0, 14_000);
    // Nobody is missing now, so the wait is over.
    expect(guest.snap).toMatchObject({ phase: 'reveal', index: 0, yours: [{ pick: 0, points: scoreAnswer(true, 14_000) }] });
  });

  it('waits no longer than the limit', async () => {
    const { host, step } = await startedGame();
    step(LIVE_TIME_MS + LATE_ANSWER_MS - 1);
    expect(host.snap.phase).toBe('question');
    step(1);
    expect(host.snap.phase).toBe('reveal');
  });

  it('ends the wait when the missing player leaves', async () => {
    const { host, guest, step } = await startedGame();
    host.answer(0, 0, 0);
    step(LIVE_TIME_MS + 500);
    guest.conn.send({ type: 'leave' });
    expect(host.snap).toMatchObject({ phase: 'reveal', startedAtServer: T0 + LIVE_TIME_MS + 500 });
  });

  it('tells a phone that another one took its place, but not one that only reconnected', async () => {
    const { server, code, host } = await startedGame();
    const phone = join(server, code, GUEST, 'phone-1');
    const again = join(server, code, GUEST, 'phone-1');
    expect(phone.messages.some((m) => m.type === 'closed')).toBe(false);
    const other = join(server, code, GUEST, 'phone-2');
    expect(again.messages.pop()).toEqual({ type: 'closed', reason: 'replaced' });
    expect(again.closed).toEqual({ clean: true });
    expect(other.snap.phase).toBe('question');
    expect(host.snap.players).toHaveLength(2);
  });

  it('plays the reveal and the next question on the server clock, in order', async () => {
    const { host, guest, step } = await startedGame();
    const seen: string[] = [];
    for (let waited = 0; waited < 2 * ROUND + 1000; waited += 250) {
      const s = guest.snap;
      const label = `${s.phase}${s.index}`;
      if (seen[seen.length - 1] !== label) seen.push(label);
      expect(s.standings).toBeNull(); // the ranking waits for the final
      if (s.phase !== 'final') expect(s.endsAtServer! - s.startedAtServer).toBe(s.phase === 'question' ? LIVE_TIME_MS : REVEAL_MS);
      step(250);
    }
    expect(seen.slice(0, 5)).toEqual(['question0', 'reveal0', 'question1', 'reveal1', 'question2']);
    expect(host.snap.index).toBe(guest.snap.index);
  });

  it('ranks the room at the end and pays 5 per correct answer plus 25 for first place', async () => {
    const env = await startedGame();
    const { host, guest } = env;
    playOn(env, [host, guest], (p, i) => (p === host ? 0 : i % 2 === 0 ? 0 : 1));
    expect(host.snap.phase).toBe('final');
    const rows = host.snap.standings!;
    expect(rows.map((r) => r.rank)).toEqual([1, 2]);
    expect(rows[0]).toMatchObject({ id: HOST.id, correct: LIVE_SIZE });
    expect(rows[1]).toMatchObject({ id: GUEST.id, correct: Math.ceil(LIVE_SIZE / 2) });
    expect(host.snap.coins).toBe(liveCoins(LIVE_SIZE, 1));
    expect(guest.snap.coins).toBe(liveCoins(Math.ceil(LIVE_SIZE / 2), 2));
    expect(host.snap.endsAtServer).toBeNull();
  });

  it('closes a finished room after the linger time, and a returning player is told', async () => {
    const env = await startedGame();
    const { server, code, host, guest, step } = env;
    playOn(env, [host, guest], () => 0);
    expect(host.snap.phase).toBe('final');
    guest.conn.close();
    step(FINAL_LINGER_MS - 5000);
    expect(join(server, code, GUEST).snap.phase).toBe('final'); // still there to read the result
    step(10_000);
    expect(host.messages).toContainEqual({ type: 'closed', reason: 'expired' });
    expect(await server.lookup(code, GUEST)).toEqual({ ok: false, reason: 'closed' });
  });

  it('lets a player leave mid-game without stalling the others, and drops them from the standings', async () => {
    const env = await startedGame();
    const { server, code, host, guest, step } = env;
    step(1000);
    guest.conn.send({ type: 'leave' });
    expect(guest.closed).toEqual({ clean: true });
    expect(host.snap.players.map((p) => p.id)).toEqual([HOST.id]);
    // The host is the only player left, so answering ends the question at once.
    host.answer(0, 0, 900);
    expect(host.snap.phase).toBe('reveal');
    playOn(env, [host], () => 0);
    expect(host.snap.phase).toBe('final');
    expect(host.snap.standings!.map((r) => r.id)).toEqual([HOST.id]);
    expect(await server.lookup(code, GUEST)).toMatchObject({ ok: false });
  });

  it('closes the room when the last person leaves mid-game', async () => {
    const { server, code, host, guest, step } = await startedGame();
    step(1000);
    guest.conn.send({ type: 'leave' });
    host.conn.send({ type: 'leave' });
    expect(await server.lookup(code, HOST)).toEqual({ ok: false, reason: 'closed' });
  });

  it('gives a room a different gameId each time, even when a code is reused', async () => {
    const a = await startedGame();
    const first = a.host.snap.gameId;
    a.server.adminClose(a.code);
    a.step(11 * 60_000);
    // After the tombstone is gone the same code is free again.
    const reused = a.server.openCodes();
    expect(reused).not.toContain(a.code);
    const b = await a.server.create(HOST);
    const second = join(a.server, b.code, HOST).snap.gameId;
    expect(second).not.toBe(first);
  });
});

describe('rooms with bots', () => {
  it('fills a room you host with at most 7 bots, and the host can start once one has joined', async () => {
    const { server, step } = setup({ bots: true });
    const room = await server.create(HOST);
    const host = join(server, room.code, HOST);
    expect(host.snap.players).toHaveLength(1);
    host.conn.send({ type: 'start' });
    expect(host.errors()).toEqual(['need_players']);
    step(30_000);
    expect(host.snap.players.length).toBeGreaterThanOrEqual(4);
    expect(host.snap.players.length).toBeLessThanOrEqual(8);
    host.conn.send({ type: 'start' });
    expect(host.snap.phase).toBe('question');
  });

  it('plays a whole game to the end within the time bound, with sorted ranks and coins', async () => {
    const env = setup({ bots: true });
    const room = await env.server.create(HOST);
    const host = join(env.server, room.code, HOST);
    env.step(30_000);
    host.conn.send({ type: 'start' });
    playOn(env, [host], (_p, i) => (i % 2 === 0 ? 0 : 3), LIVE_SIZE * ROUND + 1000);
    expect(host.snap.phase).toBe('final');
    const rows = host.snap.standings!;
    expect(rows.length).toBe(host.snap.players.length);
    expect(rows.map((r) => r.rank)).toEqual([...rows.map((r) => r.rank)].sort((a, b) => a - b));
    expect(rows.map((r) => r.score)).toEqual([...rows.map((r) => r.score)].sort((a, b) => b - a));
    const me = rows.find((r) => r.id === HOST.id)!;
    expect(host.snap.coins).toBe(liveCoins(me.correct, me.rank));
  });

  it('opens a bot-hosted demo room for an unused code, which starts on its own', async () => {
    const { server, step } = setup({ bots: true });
    const lookup = await server.lookup('4821');
    expect(lookup.ok).toBe(true);
    if (!lookup.ok) return;
    expect(lookup.room.hostName).not.toBe('Hana');
    const me = join(server, '4821', HOST);
    expect(me.snap.hostId).not.toBe(HOST.id);
    expect(me.snap.phase).toBe('lobby');
    me.conn.send({ type: 'start' });
    expect(me.errors()).toEqual(['not_host']);
    step(40_000);
    expect(me.snap.phase).toBe('question');
    expect(me.snap.players.length).toBeGreaterThanOrEqual(3);
  });

  it('does not start a demo room nobody has joined', async () => {
    const { server, step } = setup({ bots: true });
    await server.lookup('4821');
    step(120_000);
    const late = join(server, '4821', HOST);
    expect(late.snap.phase).toBe('lobby');
  });
});

/** The player list a phone holds after everything the server told it. */
const heldBy = (p: Player) => p.messages.reduce(applyAll, initialRoomState).snapshot!.players;
const applyAll = (s: RoomState, m: ServerMessage) => reduceRoom(s, m, T0);

function joinRoster(server: Server, code: string, who: Who) {
  const p = join(server, code, who);
  p.conn.send({ type: 'join', roster: true });
  p.messages.length = 0;
  p.conn.send({ type: 'join', roster: true });
  return p;
}

describe('lobby changes, countdown and ping, as the real server does them', () => {
  it('sends a join to a current phone as one player, and to an older one as the whole room', async () => {
    const { server } = setup();
    const { code } = await server.create(HOST);
    const now = joinRoster(server, code, HOST);
    const old = join(server, code, GUEST);
    now.messages.length = old.messages.length = 0;
    const third = join(server, code, { id: 'p3', name: 'Sara' });
    expect(now.messages).toEqual([{ type: 'players', set: [expect.objectContaining({ id: 'p3' })], left: [] }]);
    expect(old.messages.map((m) => m.type)).toEqual(['state']);
    third.conn.send({ type: 'leave' });
    expect(now.messages[1]).toEqual({ type: 'players', set: [], left: ['p3'] });
  });

  it('adds up to the same list as whole snapshots', async () => {
    const { server } = setup();
    const { code } = await server.create(HOST);
    const now = joinRoster(server, code, HOST);
    const old = join(server, code, GUEST);
    const c = join(server, code, { id: 'p3', name: 'Sara' });
    join(server, code, { id: 'p4', name: 'Dawit' });
    c.conn.close();
    now.conn.send({ type: 'kick', playerId: 'p4' });
    join(server, code, { id: 'p5', name: 'Ruth' });
    expect(heldBy(now)).toEqual(old.snap.players);
  });

  it('starts at zero with two players, on the server clock', async () => {
    const { server, step } = setup();
    const { code } = await server.create(HOST);
    const host = joinRoster(server, code, HOST);
    const guest = join(server, code, GUEST);
    guest.conn.send({ type: 'countdown', seconds: 30 });
    expect(guest.errors()).toEqual(['not_host']);
    host.conn.send({ type: 'countdown', seconds: 5 });
    expect(host.errors()).toEqual(['bad_message']);
    host.conn.send({ type: 'countdown', seconds: 30 });
    expect(host.messages.at(-1)).toEqual({ type: 'countdown', startsAtServer: T0 + 30_000, serverNow: T0 });
    expect(guest.snap).toMatchObject({ startsAtServer: T0 + 30_000, endsAtServer: null });
    step(29_000);
    expect(guest.snap.phase).toBe('lobby');
    step(1000);
    expect(guest.snap).toMatchObject({ phase: 'question', index: 0, startsAtServer: null, startedAtServer: T0 + 30_000 });
  });

  it('clears the countdown and tells a host who is alone, and can be cancelled', async () => {
    const { server, step } = setup();
    const { code } = await server.create(HOST);
    const host = joinRoster(server, code, HOST);
    host.conn.send({ type: 'countdown', seconds: 10 });
    step(10_000);
    expect(host.errors()).toEqual(['need_players']);
    expect(host.messages.at(-1)).toMatchObject({ type: 'countdown', startsAtServer: null });
    const guest = join(server, code, GUEST);
    host.conn.send({ type: 'countdown', seconds: 10 });
    host.conn.send({ type: 'countdown', seconds: 0 });
    step(60_000);
    expect(guest.snap.phase).toBe('lobby');
  });

  it('answers a ping with the server clock', async () => {
    const { server } = setup();
    const { code } = await server.create(HOST);
    const host = join(server, code, HOST);
    host.conn.send({ type: 'ping', id: 4 });
    expect(host.messages.at(-1)).toEqual({ type: 'pong', id: 4, serverNow: T0 });
  });
});

describe('the event room', () => {
  it('can be joined until it starts, and moves to the host’s next room after the game', async () => {
    const env = await startedGame();
    const { server, code, host, guest } = env;
    expect(await server.event(GUEST)).toEqual({ on: false, room: null, canJoin: false });
    expect(server.markEvent('0000')).toBe(false);
    expect(server.markEvent(code)).toBe(true);
    const late: Who = { id: 'late', name: 'Late' };
    expect(await server.event(late)).toMatchObject({ on: true, canJoin: false, room: { code, phase: 'question' } });
    expect((await server.event(GUEST)).canJoin).toBe(true);
    playOn(env, [host, guest], () => 0);
    expect(await server.event(GUEST)).toMatchObject({ on: true, canJoin: false });
    expect(server.markEvent(code)).toBe(false);

    const other = await server.create({ id: 'other', name: 'Other' });
    expect((await server.event(late)).room?.code).not.toBe(other.code);
    const next = await server.create(HOST);
    expect(await server.event(late)).toMatchObject({ canJoin: true, room: { code: next.code } });
    server.adminClose(next.code);
    expect(await server.event(late)).toEqual({ on: true, room: null, canJoin: false });
    const after = await server.create(HOST);
    expect((await server.event(late)).room).toBeNull(); // staff closed the last one
    expect(server.markEvent(after.code)).toBe(true);
    server.endEvent();
    expect((await server.event(late)).on).toBe(false);
  });

  it('a demo event opens a new room a while after each game starts', async () => {
    const { server, step } = setup({ bots: true });
    expect(server.demoToggleEvent()).toBe(true);
    const first = (await server.event(GUEST)).room!;
    const me = join(server, first.code, GUEST);
    expect(me.snap.startsAtServer).toBeGreaterThan(T0);
    while (me.snap.phase === 'lobby') step(500);
    const late: Who = { id: 'late', name: 'Late' };
    expect((await server.event(late)).canJoin).toBe(false);
    step(21_000);
    const second = await server.event(late);
    expect(second.canJoin).toBe(true);
    expect(second.room!.code).not.toBe(first.code);
    expect(server.demoToggleEvent()).toBe(false);
  });
});
