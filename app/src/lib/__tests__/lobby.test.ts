import { am } from '@/i18n/am';
import { en, type StringKey } from '@/i18n/en';
import { PRACTICE } from '@/data/practice';
import { QUESTIONS } from '@/data/questions';
import type { EventStatus, RoomPlayerView, RoomSnapshot, RoomStandingRow } from '@/services/api/contracts';
import { addTrip, qualityOf } from '../connection';
import { COUNTDOWN_CHOICES, MAX_COUNTDOWN, MIN_COUNTDOWN } from '../live';
import { askAgainMs, LOBBY_SHOWN, lobbyPlayers, nextStep, roomToEnter, topRows } from '../lobby';
import { applyPlayers, initialRoomState, reduceRoom, startsInMs, type RoomState } from '../roomClient';

const player = (id: string, over: Partial<RoomPlayerView> = {}): RoomPlayerView => ({ id, name: id, host: false, connected: true, answered: false, ...over });
const many = (n: number) => Array.from({ length: n }, (_, i) => player(`p${i + 1}`, { host: i === 0 }));

function lobby(players: RoomPlayerView[], over: Partial<RoomSnapshot> = {}): RoomState {
  const snapshot: RoomSnapshot = {
    type: 'state', code: '4821', gameId: 'g', you: 'p2', hostId: 'p1', maxPlayers: 200, phase: 'lobby', index: -1, total: 7, question: null,
    startedAtServer: 1000, endsAtServer: null, startsAtServer: null, serverNow: 1000, players, yours: [], standings: null, picks: null, coins: null, ...over,
  };
  return reduceRoom(initialRoomState, snapshot, 1000);
}

describe('a lobby of 200', () => {
  it('shows a limited number, with you and the host first, and counts the rest', () => {
    const { shown, hidden } = lobbyPlayers(many(200), 'p150');
    expect(shown).toHaveLength(LOBBY_SHOWN);
    expect(shown.slice(0, 3).map((p) => p.id)).toEqual(['p150', 'p1', 'p2']);
    expect(hidden).toBe(200 - LOBBY_SHOWN);
  });

  it('shows everyone in a small room, and to a host who asks', () => {
    expect(lobbyPlayers(many(5), 'p1')).toMatchObject({ hidden: 0, shown: { length: 5 } });
    expect(lobbyPlayers(many(200), 'p1', 200)).toMatchObject({ hidden: 0, shown: { length: 200 } });
  });

  it('shows the top of the ranking, and your own row when it is further down', () => {
    const rows: RoomStandingRow[] = many(200).map((p, i) => ({ id: p.id, name: p.name, score: 1000 - i, correct: 1, rank: i + 1 }));
    expect(topRows(rows, 'p150')).toMatchObject({ top: { length: 10 }, mine: { rank: 150 } });
    expect(topRows(rows, 'p3').mine).toBeNull();
    expect(topRows(rows.slice(0, 4), 'p3')).toMatchObject({ top: { length: 4 }, mine: null });
  });
});

describe('changes to the player list', () => {
  it('adds new players last, updates others in place, and is the same when it comes twice', () => {
    const set = [player('p2', { connected: false }), player('p9')];
    const once = applyPlayers(many(3), set, ['p3']);
    expect(once.map((p) => p.id)).toEqual(['p1', 'p2', 'p9']);
    expect(once[1].connected).toBe(false);
    expect(applyPlayers(once, set, ['p3'])).toEqual(once);
  });

  it('puts someone who left and came back at the end, as the server does', () => {
    expect(applyPlayers(many(3), [player('p2')], ['p2']).map((p) => p.id)).toEqual(['p1', 'p3', 'p2']);
  });

  it('clears "wait for another player" once one arrives, and nothing else', () => {
    let s = reduceRoom(lobby(many(1)), { type: 'error', code: 'need_players', message: '' }, 1);
    s = reduceRoom(s, { type: 'players', set: [player('p1', { connected: false })], left: [] }, 2);
    expect(s.notice).toBe('need_players');
    s = reduceRoom(s, { type: 'players', set: [player('p2')], left: [] }, 3);
    expect(s.notice).toBeNull();
    expect(s.snapshot!.players).toHaveLength(2);
  });

  it('ignores a message it does not know', () => {
    const s = lobby(many(2));
    expect(reduceRoom(s, { type: 'from-the-future' } as never, 5)).toBe(s);
  });
});

describe('the start countdown', () => {
  it('counts on the server clock, whatever the phone says', () => {
    // This phone's clock is an hour behind the server's.
    const hour = 3_600_000;
    const s = reduceRoom(lobby(many(2)), { type: 'countdown', startsAtServer: hour + 61_000, serverNow: hour + 1000 }, 1000);
    expect(startsInMs(s.snapshot!, 1000 + Math.max(...s.clockSamples))).toBe(60_000);
    expect(startsInMs(s.snapshot!, hour + 99_000)).toBe(0);
  });

  it('is off when cancelled, once the game runs, and with an older server', () => {
    expect(startsInMs(lobby([], { startsAtServer: null }).snapshot!, 0)).toBeNull();
    expect(startsInMs(lobby([], { startsAtServer: undefined }).snapshot!, 0)).toBeNull();
    expect(startsInMs(lobby([], { startsAtServer: 5000, phase: 'question' }).snapshot!, 0)).toBeNull();
  });

  it('tells the host why it stopped', () => {
    let s = reduceRoom(lobby(many(1)), { type: 'error', code: 'need_players', message: '' }, 1);
    s = reduceRoom(s, { type: 'countdown', startsAtServer: null, serverNow: 1 }, 1);
    expect(s.notice).toBe('need_players');
    expect(reduceRoom(s, { type: 'countdown', startsAtServer: 9000, serverNow: 1 }, 1).notice).toBeNull();
  });

  it('offers only lengths the server takes', () => {
    for (const c of COUNTDOWN_CHOICES) expect(c >= MIN_COUNTDOWN && c <= MAX_COUNTDOWN).toBe(true);
  });
});

describe('the connection sign', () => {
  const after = (...trips: number[]) => qualityOf(trips.reduce<number[]>(addTrip, []));
  it('is unknown, then good, then weak only when it lasts', () => {
    expect(after()).toBeNull();
    expect(after(80)).toBe('good');
    expect(after(80, 90, 4000)).toBe('good');
    expect(after(80, 1500, Infinity)).toBe('weak');
    expect(after(80, 1500, Infinity, 90, 85)).toBe('good');
  });
});

describe('the next game', () => {
  const room = (over = {}) => ({ code: '4821', hostName: 'Hana', players: 3, maxPlayers: 50, phase: 'lobby' as const, ...over });
  const on = (over: Partial<EventStatus> = {}): EventStatus => ({ on: true, room: room(), canJoin: true, ...over });

  it('offers the event room, or says what it is waiting for', () => {
    expect(nextStep(on())).toEqual({ kind: 'join', code: '4821' });
    expect(nextStep(on({ room: null, canJoin: false }))).toEqual({ kind: 'wait', why: 'opening' });
    expect(nextStep(on({ canJoin: false }))).toEqual({ kind: 'wait', why: 'full' });
    expect(nextStep(on({ canJoin: false, room: room({ phase: 'reveal' }) as never }))).toEqual({ kind: 'wait', why: 'playing' });
    expect(nextStep(on({ canJoin: false, room: room({ phase: 'final' }) as never }))).toEqual({ kind: 'wait', why: 'opening' });
  });

  it('shows nothing without an event, except to someone who came by the link', () => {
    const off: EventStatus = { on: false, room: null, canJoin: false };
    expect(nextStep(off)).toEqual({ kind: 'none' });
    expect(nextStep(null)).toEqual({ kind: 'none' });
    expect(nextStep(off, true)).toEqual({ kind: 'wait', why: 'opening' });
  });

  it('takes in only someone who waited, and not off a result they were just shown', () => {
    const join = nextStep(on());
    expect(roomToEnter(join, false, false)).toBeNull();
    expect(roomToEnter(join, true, true)).toBeNull();
    expect(roomToEnter(join, true, false)).toBe('4821');
    expect(roomToEnter({ kind: 'wait', why: 'full' }, true, false)).toBeNull();
  });

  it('asks often only while it matters, at slightly different times', () => {
    expect([askAgainMs(true, 0), askAgainMs(true, 1), askAgainMs(false, 0)]).toEqual([2500, 3500, 10_000]);
  });
});

describe('texts', () => {
  it('have the same blanks in English and Amharic', () => {
    const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(en).filter((k) => k.startsWith('live.') || k.startsWith('demo.')) as StringKey[]) {
      expect([key, am[key].length > 0, blanks(am[key])]).toEqual([key, true, blanks(en[key])]);
    }
  });

  it('the practice question is not one of the bank', () => {
    expect(QUESTIONS.some((q) => q.id === PRACTICE.question.id || q.text.en === PRACTICE.question.text.en)).toBe(false);
  });
});
