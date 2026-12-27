import type { RoomSnapshot } from '@/services/api/contracts';
import { clockOffset, initialRoomState, myMarks, myStanding, reduceRoom, remainingMs, topRows } from '../roomClient';

function snapshot(over: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    type: 'state',
    code: '4821',
    gameId: '4821-abc',
    you: 'me',
    hostId: 'me',
    maxPlayers: 20,
    phase: 'question',
    index: 0,
    total: 7,
    question: { id: 'q1', order: [0, 1, 2, 3] },
    startedAtServer: 1000,
    endsAtServer: 16_000,
    serverNow: 5000,
    players: [],
    yours: [],
    standings: null,
    picks: null,
    coins: null,
    ...over,
  };
}

describe('clockOffset', () => {
  it('is zero with no samples', () => {
    expect(clockOffset([])).toBe(0);
  });

  it('takes the largest recent sample, because delay only ever makes a sample smaller', () => {
    expect(clockOffset([4000, 4300, 3900])).toBe(4300);
    // A phone whose clock is behind sees a positive offset, one that is ahead sees a negative one.
    expect(clockOffset([-2500, -2480, -2900])).toBe(-2480);
  });

  it('forgets samples older than the last eight', () => {
    const old = [9999, ...Array.from({ length: 8 }, () => 100)];
    expect(clockOffset(old)).toBe(100);
  });
});

describe('reduceRoom', () => {
  it('keeps the latest snapshot and a clock sample for each', () => {
    const a = reduceRoom(initialRoomState, snapshot({ serverNow: 5000 }), 1000);
    expect(a.snapshot?.serverNow).toBe(5000);
    expect(a.clockSamples).toEqual([4000]);
    const b = reduceRoom(a, snapshot({ serverNow: 5600 }), 1500);
    expect(b.clockSamples).toEqual([4000, 4100]);
    expect(clockOffset(b.clockSamples)).toBe(4100);
  });

  it('caps the samples it keeps', () => {
    let s = initialRoomState;
    for (let i = 0; i < 20; i++) s = reduceRoom(s, snapshot(), i);
    expect(s.clockSamples).toHaveLength(8);
  });

  it('ends the visit for a room that is not there, full, started, or one the player was removed from', () => {
    const cases = [
      ['room_not_found', 'not_found'],
      ['room_full', 'full'],
      ['room_started', 'started'],
      ['kicked', 'kicked'],
    ] as const;
    for (const [code, gone] of cases) {
      expect(reduceRoom(initialRoomState, { type: 'error', code, message: '' }, 0).gone).toBe(gone);
    }
  });

  it('ends the visit when the room is closed, and says who closed it', () => {
    expect(reduceRoom(initialRoomState, { type: 'closed', reason: 'host_left' }, 0).gone).toBe('host_left');
    expect(reduceRoom(initialRoomState, { type: 'closed', reason: 'admin' }, 0).gone).toBe('admin');
    expect(reduceRoom(initialRoomState, { type: 'closed', reason: 'expired' }, 0).gone).toBe('expired');
    expect(reduceRoom(initialRoomState, { type: 'kicked', by: 'admin' }, 0).gone).toBe('kicked');
  });

  it('shows other refusals as a notice that the next snapshot clears, without ending the game', () => {
    const s0 = reduceRoom(initialRoomState, snapshot(), 0);
    const s1 = reduceRoom(s0, { type: 'error', code: 'not_host', message: '' }, 1);
    expect(s1).toMatchObject({ notice: 'not_host', gone: null });
    expect(s1.snapshot).toBe(s0.snapshot);
    expect(reduceRoom(s1, snapshot(), 2).notice).toBeNull();
  });
});

describe('helpers', () => {
  it('measures time left on the server clock, never below zero, and zero where a phase has no end', () => {
    expect(remainingMs(snapshot({ endsAtServer: 16_000 }), 10_000)).toBe(6000);
    expect(remainingMs(snapshot({ endsAtServer: 16_000 }), 20_000)).toBe(0);
    expect(remainingMs(snapshot({ phase: 'lobby', endsAtServer: null }), 20_000)).toBe(0);
  });

  it('finds your own row, and none outside standings', () => {
    const rows = [
      { id: 'a', name: 'A', score: 200, correct: 2, rank: 1, prevRank: 1 },
      { id: 'me', name: 'Me', score: 100, correct: 1, rank: 2, prevRank: 2 },
    ];
    expect(myStanding(snapshot({ phase: 'standings', standings: rows }))?.rank).toBe(2);
    expect(myStanding(snapshot())).toBeNull();
  });

  it('marks answers for the progress dots: right, wrong, and a miss or timeout', () => {
    const s = snapshot({ yours: [{ pick: 0, points: 140 }, { pick: 2, points: 0 }, { pick: null, points: 0 }, null] });
    expect(myMarks(s, 4)).toEqual(['correct', 'wrong', 'timeout', 'timeout']);
    expect(myMarks(s, 1)).toEqual(['correct']);
  });
});

describe('answered messages', () => {
  const player = (id: string) => ({ id, name: id, host: false, connected: true, answered: false });
  const start = reduceRoom(initialRoomState, snapshot({ phase: 'question', index: 2, players: [player('a'), player('b')] }), 0);

  it('marks who answered the current question', () => {
    const next = reduceRoom(start, { type: 'answered', index: 2, ids: ['b'] }, 1);
    expect(next.snapshot?.players.map((p) => p.answered)).toEqual([false, true]);
  });

  it('ignores one for another question, or before any snapshot', () => {
    expect(reduceRoom(start, { type: 'answered', index: 1, ids: ['a'] }, 1)).toBe(start);
    expect(reduceRoom(initialRoomState, { type: 'answered', index: 0, ids: ['a'] }, 1)).toBe(initialRoomState);
  });
});

describe('topRows', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}` }));

  it('adds your own row only when you are below the top', () => {
    expect(topRows(rows, 'p3', 10).map((r) => r.id)).toEqual(rows.slice(0, 10).map((r) => r.id));
    expect(topRows(rows, 'p42', 10).map((r) => r.id)).toEqual([...rows.slice(0, 10).map((r) => r.id), 'p42']);
    expect(topRows(rows, 'nobody', 10)).toHaveLength(10);
  });
});
