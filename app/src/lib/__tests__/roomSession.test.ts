import type { ClientMessage, RoomConnection, RoomListener, ServerMessage } from '@/services/api/contracts';
import { FakeRoomServer, type Who } from '@/services/api/local/roomServer';
import { LIVE_TIME_MS } from '../live';
import { JOIN_TIMEOUT_MS, type RoomState } from '../roomClient';
import { openRoomSession, type PendingAnswer, type RoomLink } from '../roomSession';
import { scoreAnswer } from '../scoring';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const HOST: Who = { id: 'host-1', name: 'Hana' };
const ME: Who = { id: 'me', name: 'Abel' };

beforeEach(() => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  jest.useRealTimers();
});

/** A player on a bad network: the room is the real demo server, and `net` decides what reaches it. */
async function setup() {
  const server = new FakeRoomServer({ autoTick: false, sync: true, bots: false, today: () => '2026-11-14' });
  const ticking = setInterval(() => server.tick(), 100);
  const { code } = await server.create(HOST);
  const hostMessages: ServerMessage[] = [];
  const host = server.connect(code, { onMessage: (m) => hostMessages.push(m), onClose: () => {} }, HOST);
  host.send({ type: 'join' });

  const net = {
    /** up: works. down: a connection fails at once. hang: it opens nothing and never fails. lossy: open, but what the app sends is lost. */
    mode: 'up' as 'up' | 'down' | 'hang' | 'lossy',
    tries: [] as number[],
    sent: [] as ClientMessage[],
    drop: () => {},
    say: (_m: ServerMessage) => {},
  };
  const connect = (listener: RoomListener): RoomConnection => {
    net.tries.push(Date.now());
    if (net.mode === 'down') {
      const t = setTimeout(() => listener.onClose({ clean: false }), 10);
      return { send: () => {}, close: () => clearTimeout(t) };
    }
    if (net.mode === 'hang') return { send: () => {}, close: () => {} };
    let open = true;
    const inner = server.connect(code, listener, ME);
    net.drop = () => {
      open = false;
      inner.close();
      listener.onClose({ clean: false });
    };
    net.say = (m) => listener.onMessage(m);
    return {
      send: (m) => {
        if (!open) return; // as a socket that isn't open does
        net.sent.push(m);
        if (net.mode !== 'lossy' || m.type === 'join') inner.send(m);
      },
      close: () => {
        open = false;
        inner.close();
      },
    };
  };
  const seen = { room: null as RoomState | null, links: [] as RoomLink[], pending: null as PendingAnswer | null, unauthorized: 0 };
  const session = openRoomSession({
    connect,
    join: { type: 'join', instance: 'phone-1' },
    onRoom: (r) => (seen.room = r),
    onLink: (l) => seen.links.push(l),
    onPending: (p) => (seen.pending = p),
    onUnauthorized: () => seen.unauthorized++,
  });
  const answers = () => net.sent.filter((m) => m.type === 'answer');
  const link = () => seen.links[seen.links.length - 1];
  const done = () => {
    session.stop();
    clearInterval(ticking);
  };
  return { server, code, host, net, seen, session, answers, link, done };
}

const wait = (ms: number) => jest.advanceTimersByTime(ms);
/** Time between one try and the next. */
const gaps = (tries: number[]) => tries.slice(1).map((t, i) => t - tries[i]);

describe('an answer on a bad network', () => {
  it('is sent once when the connection is good', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(2000);
    g.session.answer(1);
    expect(g.answers()).toEqual([{ type: 'answer', index: 0, pick: 1, clientMs: 2000 }]);
    expect(g.seen.room!.snapshot!.yours[0]?.pick).toBe(1);
    expect(g.seen.pending).toBeNull();
    g.done();
  });

  it('is kept while the socket is down, and sent after reconnecting with the time of the tap', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(3000);
    g.net.mode = 'down';
    g.net.drop();
    wait(500);
    g.session.answer(0);
    expect(g.answers()).toEqual([]);
    expect(g.seen.pending).toMatchObject({ index: 0, pick: 0, clientMs: 3500 });
    g.net.mode = 'up';
    wait(600); // the first retry
    expect(g.answers()).toEqual([{ type: 'answer', index: 0, pick: 0, clientMs: 3500 }]);
    expect(g.seen.room!.snapshot!.yours[0]?.pick).toBe(0);
    expect(g.seen.pending).toBeNull();
    g.host.send({ type: 'answer', index: 0, pick: 1, clientMs: 4000 });
    expect(g.seen.room!.snapshot!.yours[0]?.points).toBe(scoreAnswer(true, 3500));
    g.done();
  });

  it('is sent again when the connection died before the server had it, however often that happens', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(1000);
    g.net.mode = 'lossy';
    g.session.answer(2);
    g.net.drop();
    wait(1100);
    g.net.drop();
    g.net.mode = 'up';
    wait(1100);
    expect(g.answers()).toEqual(Array(3).fill({ type: 'answer', index: 0, pick: 2, clientMs: 1000 }));
    expect(g.seen.room!.snapshot!.yours[0]?.pick).toBe(2);
    g.net.drop();
    wait(1100);
    expect(g.answers()).toHaveLength(3); // confirmed, so not sent again
    g.done();
  });

  it('is dropped once its question has ended, and never sent for the next one', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(14_000);
    g.net.mode = 'down';
    g.net.drop();
    g.session.answer(0);
    wait(8000); // question 0 closes at 17 s and its reveal ends at 20 s
    g.net.mode = 'up';
    wait(5000);
    expect(g.seen.room!.snapshot).toMatchObject({ phase: 'question', index: 1 });
    expect(g.answers()).toEqual([]);
    expect(g.seen.pending).toBeNull();
    g.done();
  });

  it('counts when the phone comes back just after time, while the server is still waiting', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(14_500);
    g.net.mode = 'down';
    g.net.drop();
    g.session.answer(0);
    g.net.mode = 'up';
    wait(1100);
    expect(g.seen.room!.snapshot).toMatchObject({ phase: 'question', index: 0, yours: [{ pick: 0 }] });
    g.done();
  });

  it('cannot be given after the phone’s time is up', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    wait(LIVE_TIME_MS + 100);
    expect(g.seen.room!.snapshot!.phase).toBe('question');
    g.session.answer(0);
    expect(g.seen.pending).toBeNull();
    expect(g.answers()).toEqual([]);
    g.done();
  });

  it('is settled quietly when the server already had it', async () => {
    const g = await setup();
    g.host.send({ type: 'start' });
    g.net.mode = 'lossy';
    g.session.answer(0);
    g.net.say({ type: 'error', code: 'already_answered', message: '' });
    expect(g.seen.pending).toBeNull();
    expect(g.seen.room!.notice).toBeNull();
    g.done();
  });
});

describe('reconnecting', () => {
  it('keeps trying, at most 5 s apart, says it is offline after 3 failures, and comes back by itself', async () => {
    const g = await setup();
    g.net.tries.length = 0;
    g.net.mode = 'down';
    g.net.drop();
    wait(60_000);
    // Each failure takes 10 ms here.
    expect(gaps(g.net.tries).slice(0, 5)).toEqual([2010, 4010, 5010, 5010, 5010]);
    expect(g.net.tries.length).toBeGreaterThan(10);
    expect(g.seen.links.slice(-10, -9)).toEqual(['offline']);
    expect(g.seen.links.filter((l) => l === 'reconnecting')).toHaveLength(3);
    g.net.mode = 'up';
    wait(5100);
    expect(g.link()).toBe('live');
    g.done();
  });

  it('tries at once on Retry', async () => {
    const g = await setup();
    g.net.mode = 'down';
    g.net.drop();
    wait(30_000);
    expect(g.link()).toBe('offline');
    g.net.mode = 'up';
    g.session.retry();
    expect(g.link()).toBe('live');
    g.done();
  });

  it('gives up on a connection that hangs, and starts another', async () => {
    const g = await setup();
    g.net.mode = 'hang';
    g.net.drop();
    wait(1100);
    const tries = g.net.tries.length;
    g.net.mode = 'up';
    wait(JOIN_TIMEOUT_MS - 200);
    expect(g.net.tries).toHaveLength(tries);
    wait(2200);
    expect(g.link()).toBe('live');
    g.done();
  });

  it('stops when the room is gone', async () => {
    const g = await setup();
    g.net.mode = 'down';
    g.net.drop();
    g.server.adminClose(g.code);
    g.net.mode = 'up';
    wait(1100);
    expect(g.seen.room!.gone).toBe('admin');
    const tries = g.net.tries.length;
    wait(60_000);
    expect(g.net.tries).toHaveLength(tries);
    g.done();
  });

  it('stops when the player leaves', async () => {
    const g = await setup();
    g.net.mode = 'down';
    g.net.drop();
    g.session.leave();
    const tries = g.net.tries.length;
    wait(60_000);
    expect(g.net.tries).toHaveLength(tries);
    g.done();
  });

  it('stops when another phone takes over, until the player asks to play here', async () => {
    const g = await setup();
    const other: ServerMessage[] = [];
    g.server.connect(g.code, { onMessage: (m) => other.push(m), onClose: () => {} }, ME).send({ type: 'join', instance: 'phone-2' });
    expect(g.seen.room!.gone).toBe('replaced');
    const tries = g.net.tries.length;
    wait(60_000);
    expect(g.net.tries).toHaveLength(tries);
    g.session.playHere();
    expect(g.seen.room!.gone).toBeNull();
    expect(g.link()).toBe('live');
    expect(other.pop()).toEqual({ type: 'closed', reason: 'replaced' });
    g.done();
  });

  it('asks for a new access token when the old one is turned down, and tries again', async () => {
    const g = await setup();
    g.net.say({ type: 'error', code: 'unauthorized', message: '' });
    g.net.drop();
    expect(g.seen.unauthorized).toBe(1);
    expect(g.seen.room!.notice).toBeNull();
    wait(1100);
    expect(g.link()).toBe('live');
    g.done();
  });
});

describe('measuring the connection', () => {
  async function measured() {
    const g = await setup();
    g.done(); // this one wants its own session, which listens for the quality
    const quality: (string | null)[] = [];
    const sent: ClientMessage[] = [];
    let listener!: RoomListener;
    const net = { delay: 50 as number | null };
    const session = openRoomSession({
      connect: (l) => {
        listener = l;
        const inner = g.server.connect(g.code, l, ME);
        return {
          close: () => inner.close(),
          send: (m) => {
            sent.push(m);
            if (m.type !== 'ping') inner.send(m);
            else if (net.delay !== null) setTimeout(() => inner.send(m), net.delay);
          },
        };
      },
      join: { type: 'join', roster: true },
      onRoom: () => {},
      onLink: () => {},
      onPending: () => {},
      onQuality: (q) => quality.push(q),
    });
    const pings = () => sent.filter((m) => m.type === 'ping').length;
    return { ...g, session, quality, net, pings, last: () => quality[quality.length - 1], say: (m: ServerMessage) => listener.onMessage(m) };
  }

  it('says good, then weak when pings are slow or lost, then good again', async () => {
    const g = await measured();
    wait(100);
    expect(g.last()).toBe('good');
    g.net.delay = null;
    wait(12_000);
    expect(g.last()).toBe('weak');
    g.net.delay = 1500;
    wait(12_000);
    expect(g.last()).toBe('weak');
    g.net.delay = 50;
    wait(12_000);
    expect(g.last()).toBe('good');
    g.session.stop();
  });

  it('stops when the game starts and when the player leaves', async () => {
    const g = await measured();
    wait(5000);
    g.host.send({ type: 'start' });
    const n = g.pings();
    expect(n).toBeGreaterThan(0);
    wait(20_000);
    expect(g.pings()).toBe(n);
    g.session.stop();
  });

  it('never pings a server from before pings, which would call it an error', async () => {
    const sent: ClientMessage[] = [];
    const g = await setup();
    g.done();
    const session = openRoomSession({
      connect: (l) =>
        g.server.connect(g.code, { ...l, onMessage: (m) => l.onMessage(m.type === 'state' ? { ...m, startsAtServer: undefined } : m) }, ME),
      join: { type: 'join' },
      onRoom: () => {},
      onLink: () => {},
      onPending: () => {},
      onQuality: () => sent.push({ type: 'leave' }),
    });
    wait(20_000);
    expect(sent).toEqual([]);
    session.stop();
  });
});
