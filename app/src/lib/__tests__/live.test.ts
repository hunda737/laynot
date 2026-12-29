import { dailyIds } from '../daily';
import {
  answerMs,
  botLiveAnswer,
  LATE_ANSWER_MS,
  LATENCY_ALLOWANCE_MS,
  liveCoins,
  livePhase,
  liveRoom,
  liveStandings,
  LIVE_SIZE,
  LIVE_TIME_MS,
  playable,
  playersAt,
  REVEAL_MS,
  roomPicks,
  type LiveAnswer,
  type PlayerAnswers,
} from '../live';

const TODAY = '2026-11-14';
const TOTAL = 3;

const ans = (pick: number | null, atMs: number, points = pick === 0 ? 100 : 0): LiveAnswer => ({ pick, atMs, points });
const player = (id: string, answers: (LiveAnswer | undefined)[], name = id): PlayerAnswers => ({ id, name, answers });

describe('live room seed', () => {
  it('is the same for the same code, with 3-7 players and 7 questions outside today’s daily', () => {
    const a = liveRoom('4821', 'host', TODAY);
    const b = liveRoom('4821', 'host', TODAY);
    expect(a.players.map((p) => p.bot.id)).toEqual(b.players.map((p) => p.bot.id));
    expect(a.players.length).toBeGreaterThanOrEqual(3);
    expect(a.players.length).toBeLessThanOrEqual(7);
    expect(a.questions).toHaveLength(LIVE_SIZE);
    const banned = dailyIds(TODAY);
    expect(a.questions.some((q) => banned.has(q.question.id))).toBe(false);
  });

  it('lets bots join over time, and a bot-hosted room starts on its own after everyone is in', () => {
    const room = liveRoom('1234', 'join', TODAY);
    expect(room.host).toBe(room.players[0].bot);
    expect(playersAt(room, 0)).toHaveLength(1);
    expect(playersAt(room, room.autoStartMs!)).toHaveLength(room.players.length);
    expect(liveRoom('1234', 'host', TODAY).autoStartMs).toBeNull();
  });

  it('answers within the question time, and the same way every time', () => {
    const room = liveRoom('4821', 'host', TODAY);
    for (const p of room.players)
      for (let i = 0; i < LIVE_SIZE; i++) {
        const a = botLiveAnswer(room, p.bot, i);
        expect(a).toEqual(botLiveAnswer(room, p.bot, i));
        expect(a.atMs).toBeLessThanOrEqual(LIVE_TIME_MS);
        expect(a.points).toBeGreaterThanOrEqual(0);
      }
  });

  it('turns a snapshot question into a playable one, or null for an unknown id', () => {
    const room = liveRoom('4821', 'host', TODAY);
    const pq = room.questions[0];
    expect(playable({ id: pq.question.id, order: pq.order })).toEqual(pq);
    // A question the app was not built with plays from what the server sent.
    const sent = { ...pq.question, id: 'gen-999', text: { en: 'New?', am: 'አዲስ?' } };
    expect(playable({ ...sent, order: [3, 2, 1, 0] })).toEqual({ question: sent, order: [3, 2, 1, 0] });
    expect(playable({ id: 'no-such-question', order: [0, 1, 2, 3] })).toBeNull();
  });
});

describe('answerMs', () => {
  it('trusts the phone within the latency allowance, and never past the server clock', () => {
    expect(answerMs(5000, 5200)).toBe(5000);
    expect(answerMs(2300, 5200)).toBe(2300); // 2.9 s of delay on a slow connection
    expect(answerMs(5300, 5200)).toBe(5200); // claims to have taken longer than the server saw
  });

  it('refuses a claimed time earlier than the server can vouch for', () => {
    expect(answerMs(0, 6000)).toBe(6000 - LATENCY_ALLOWANCE_MS);
    expect(answerMs(-50, 500)).toBe(0);
    expect(answerMs(Number.NaN, 4000)).toBe(4000);
  });

  it('never goes outside 0..question time', () => {
    expect(answerMs(99_999, 99_999)).toBe(LIVE_TIME_MS);
    expect(answerMs(1, -5)).toBe(0);
  });
});

describe('livePhase', () => {
  const both = (a0: LiveAnswer, b0: LiveAnswer) => [player('a', [a0]), player('b', [b0])];

  it('ends a question early once everyone has answered, then runs the reveal for a fixed time', () => {
    const players = both(ans(0, 1000), ans(1, 4000));
    expect(livePhase(TOTAL, 0, players, 3999)).toMatchObject({ kind: 'question', index: 0, end: 4000 });
    expect(livePhase(TOTAL, 0, players, 4000)).toMatchObject({ kind: 'reveal', index: 0, start: 4000, end: 4000 + REVEAL_MS });
    // The next question starts when the reveal ends.
    const next = 4000 + REVEAL_MS;
    expect(livePhase(TOTAL, 0, players, next - 1)).toMatchObject({ kind: 'reveal', index: 0 });
    expect(livePhase(TOTAL, 0, players, next)).toMatchObject({ kind: 'question', index: 1, start: next });
  });

  it('runs the full time while anyone has not answered', () => {
    const players = [player('a', [ans(0, 1000)]), player('b', [])];
    expect(livePhase(TOTAL, 0, players, LIVE_TIME_MS - 1)).toMatchObject({ kind: 'question', index: 0, end: LIVE_TIME_MS });
    // Past its time it waits for a late answer, but the end the phones count down to stays put.
    const closes = LIVE_TIME_MS + LATE_ANSWER_MS;
    expect(livePhase(TOTAL, 0, players, closes - 1)).toMatchObject({ kind: 'question', index: 0, end: LIVE_TIME_MS });
    expect(livePhase(TOTAL, 0, players, closes)).toMatchObject({ kind: 'reveal', start: closes });
    expect(livePhase(TOTAL, 0, [], 100)).toMatchObject({ kind: 'question', end: LIVE_TIME_MS });
  });

  it('is final after the last reveal, with a start time to measure the linger from', () => {
    const round = LIVE_TIME_MS + LATE_ANSWER_MS + REVEAL_MS;
    const players = [player('a', [])];
    expect(livePhase(TOTAL, 1000, players, 1000 + TOTAL * round - 1)).toMatchObject({ kind: 'reveal', index: TOTAL - 1 });
    expect(livePhase(TOTAL, 1000, players, 1000 + TOTAL * round)).toEqual({ kind: 'final', start: 1000 + TOTAL * round });
  });

  it('ends the wait as soon as the last answer arrives', () => {
    const players = both(ans(0, 1000), ans(1, LIVE_TIME_MS + 700));
    expect(livePhase(TOTAL, 0, players, LIVE_TIME_MS + 699)).toMatchObject({ kind: 'question', end: LIVE_TIME_MS });
    expect(livePhase(TOTAL, 0, players, LIVE_TIME_MS + 700)).toMatchObject({ kind: 'reveal', start: LIVE_TIME_MS + 700 });
  });

  it('visits every phase in order and always reaches final', () => {
    const players = [player('a', [ans(0, 2000), ans(1, 500), undefined])];
    const seen: string[] = [];
    for (let now = 0; now < 4 * (LIVE_TIME_MS + REVEAL_MS); now += 250) {
      const p = livePhase(TOTAL, 0, players, now);
      const label = p.kind === 'final' ? 'final' : `${p.kind}${p.index}`;
      if (seen[seen.length - 1] !== label) seen.push(label);
    }
    expect(seen).toEqual(['question0', 'reveal0', 'question1', 'reveal1', 'question2', 'reveal2', 'final']);
  });
});

describe('liveStandings', () => {
  it('ranks the room by total points', () => {
    const players = [
      player('a', [ans(0, 1000, 150), ans(1, 1000, 0)]),
      player('b', [ans(1, 1000, 0), ans(0, 1000, 120)]),
      player('c', [ans(0, 1000, 100), ans(0, 1000, 100)]),
    ];
    const first = liveStandings(players, 0);
    expect(first.map((r) => [r.id, r.rank])).toEqual([['a', 1], ['c', 2], ['b', 3]]);

    const second = liveStandings(players, 1);
    expect(second.map((r) => [r.id, r.score, r.rank])).toEqual([['c', 200, 1], ['a', 150, 2], ['b', 120, 3]]);
    expect(second.find((r) => r.id === 'c')).toMatchObject({ correct: 2 });
  });

  it('gives equal scores the same rank and lists them by name, then id', () => {
    const players = [player('z1', [ans(0, 1, 100)], 'Sara'), player('a1', [ans(0, 1, 100)], 'Abel'), player('m1', [ans(1, 1, 0)], 'Mimi')];
    const rows = liveStandings(players, 0);
    expect(rows.map((r) => [r.name, r.rank])).toEqual([['Abel', 1], ['Sara', 1], ['Mimi', 3]]);
    const twins = liveStandings([player('b2', [ans(0, 1, 100)], 'Twin'), player('b1', [ans(0, 1, 100)], 'Twin')], 0);
    expect(twins.map((r) => r.id)).toEqual(['b1', 'b2']);
  });

  it('counts a missing answer as zero points', () => {
    const rows = liveStandings([player('a', [undefined]), player('b', [ans(0, 1, 100)])], 0);
    expect(rows.map((r) => [r.id, r.score])).toEqual([['b', 100], ['a', 0]]);
  });

  it('handles a room of 20', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(`p${String(i).padStart(2, '0')}`, [ans(0, 1, 100 + i)]));
    const rows = liveStandings(players, 0);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toMatchObject({ id: 'p19', rank: 1 });
    expect(rows.map((r) => r.rank)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});

describe('roomPicks', () => {
  it('shows the share who picked each choice, adding to about 100%', () => {
    const players = [player('a', [ans(0, 1)]), player('b', [ans(0, 1)]), player('c', [ans(2, 1)]), player('d', [ans(null, 1)])];
    const pcts = roomPicks(players, 0);
    expect(pcts).toEqual([50, 0, 25, 0]); // the timeout is in the total but on no bar
    expect(roomPicks([], 0)).toEqual([0, 0, 0, 0]);
  });
});

describe('liveCoins', () => {
  it('pays 5 per correct answer plus 25 for first place', () => {
    expect(liveCoins(4, 1)).toBe(45);
    expect(liveCoins(4, 2)).toBe(20);
  });
});
