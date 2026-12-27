import { DUEL_COINS, encodeDuel, outcome } from '@/lib/duel';
import { encodeLeague } from '@/lib/league';
import { ApiError } from '../contracts';
import { useGame, type DailyRecord } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import { demoIncomingDuel, localDuels } from '../local/duels';
import { localFriends } from '../local/friends';
import { localLeagues } from '../local/leagues';
import { demoInviteeJoins, demoInviteeQualifies, localReferrals } from '../local/referrals';

// The stores save through AsyncStorage, which needs its test double.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

/** A finished Daily with only the fields these tests care about. */
const record = (day: string, score: number): DailyRecord => ({ day, score, correct: 5, total: 10, answers: [], coins: 0, streakAfter: 1 });

beforeEach(() => {
  useGame.getState().resetAll();
});

describe('local referrals', () => {
  it('attaches one referrer, only to a new player, never to yourself', async () => {
    const own = useSocial.getState().profileId;
    expect(await localReferrals.claim(own)).toEqual({ ok: false, reason: 'self' });
    expect(await localReferrals.claim('k3j9x2ab')).toEqual({ ok: true });
    expect(await localReferrals.claim('zzzzzzzz')).toEqual({ ok: false, reason: 'already' });
    expect((await localReferrals.getSummary()).referredBy).toBe('k3j9x2ab');
  });

  it('pays the invited player once, after sign-up and a finished Daily', async () => {
    await localReferrals.claim('k3j9x2ab');
    expect(await localReferrals.reportQualified()).toEqual({ coins: 0 }); // not signed up, no Daily

    const before = useGame.getState().coins;
    useGame.setState({
      profile: { name: 'Hana', phone: '911111111', adult: true, joinedDay: '2026-11-14' },
      dailyHistory: { '2026-11-14': record('2026-11-14', 100) },
    });
    const first = await localReferrals.reportQualified();
    expect(first.coins).toBeGreaterThan(0);
    expect(useGame.getState().coins).toBe(before + first.coins);
    expect(await localReferrals.reportQualified()).toEqual({ coins: 0 });
  });

  it('refuses a claim from a player who has already played', async () => {
    useGame.setState({ dailyHistory: { '2026-11-14': record('2026-11-14', 1) } });
    expect(await localReferrals.claim('k3j9x2ab')).toEqual({ ok: false, reason: 'not_new' });
  });

  it('pays the inviter once when a demo friend qualifies', async () => {
    demoInviteeJoins();
    const before = useGame.getState().coins;
    const out = demoInviteeQualifies();
    expect(out?.coins).toBeGreaterThan(0);
    expect(useGame.getState().coins).toBe(before + out!.coins);
    expect(demoInviteeQualifies()).toBeNull(); // nobody is waiting any more
    const summary = await localReferrals.getSummary();
    expect(summary).toMatchObject({ invited: 1, qualified: 1, coinsEarned: out!.coins });
  });
});

describe('local friends', () => {
  it('adds, lists and removes a friend, with the server rules', async () => {
    const own = useSocial.getState().profileId;
    expect(await localFriends.add(own)).toEqual({ ok: false, reason: 'self' });
    expect(await localFriends.add('x')).toEqual({ ok: false, reason: 'bad_code' });

    const added = await localFriends.add('k3j9x2ab');
    expect(added.ok).toBe(true);
    expect(await localFriends.add('k3j9x2ab')).toEqual({ ok: false, reason: 'already' });
    expect((await localFriends.getMine()).friends.map((f) => f.id)).toEqual(['k3j9x2ab']);

    await localFriends.remove('k3j9x2ab');
    expect((await localFriends.getMine()).friends).toEqual([]);
  });
});

describe('local leagues', () => {
  it('creates a league you own, with you and demo members', async () => {
    const league = await localLeagues.create('Office Crew');
    expect(league).toMatchObject({ name: 'Office Crew', owner: true });
    const detail = await localLeagues.get(league.id);
    expect(detail?.members[0]).toMatchObject({ you: true, owner: true });
    expect(detail?.members.length).toBe(league.memberCount);
    expect((await localLeagues.list()).map((l) => l.id)).toEqual([league.id]);
  });

  it('joins from an invite once and refuses a bad one', async () => {
    expect(await localLeagues.join('nonsense')).toEqual({ ok: false, reason: 'bad_invite' });
    const invite = encodeLeague({ id: 'ab12', name: 'Cousins' });
    const first = await localLeagues.join(invite);
    expect(first).toMatchObject({ ok: true, already: false });
    expect(await localLeagues.join(invite)).toMatchObject({ ok: true, already: true });
  });

  it('lets only the owner remove a member', async () => {
    const mine = await localLeagues.create('Mine');
    const theirs = await localLeagues.join(encodeLeague({ id: 'cd34', name: 'Theirs' }));
    const victim = (await localLeagues.get(mine.id))!.members.find((m) => !m.you)!;
    await localLeagues.removeMember(mine.id, victim.id);
    expect((await localLeagues.get(mine.id))!.members.map((m) => m.id)).not.toContain(victim.id);

    if (!theirs.ok) throw new Error('join failed');
    const other = (await localLeagues.get(theirs.league.id))!.members.find((m) => !m.you)!;
    await localLeagues.removeMember(theirs.league.id, other.id);
    expect((await localLeagues.get(theirs.league.id))!.members.map((m) => m.id)).toContain(other.id);
  });

  it('forgets a league you leave', async () => {
    const league = await localLeagues.create('Gone soon');
    await localLeagues.leave(league.id);
    expect(await localLeagues.get(league.id)).toBeNull();
  });

  it('ranks a league board with only its members, and the Friends board with only friends', async () => {
    const league = await localLeagues.create('Board');
    const rows = await localLeagues.board(league.id, 'week');
    const ids = new Set((await localLeagues.get(league.id))!.members.map((m) => m.id));
    expect(rows.every((r) => ids.has(r.id))).toBe(true);
    expect(rows.map((r) => r.rank)).toEqual([...rows].sort((a, b) => a.rank - b.rank).map((r) => r.rank));

    expect(await localLeagues.board('friends', 'week')).toEqual([]); // no friends, and you have not played
    await localFriends.add('k3j9x2ab');
    const friendRows = await localLeagues.board('friends', 'lastWeek');
    expect(friendRows.length).toBeLessThanOrEqual(1);
  });

  it('puts your own score on the board and marks it as yours', async () => {
    const league = await localLeagues.create('Me');
    const today = new Date();
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    useGame.setState({ dailyHistory: { [key]: record(key, 777) } });
    const rows = await localLeagues.board(league.id, 'today');
    expect(rows.find((r) => r.me)).toMatchObject({ score: 777 });
  });
});

describe('local duels', () => {
  /** A friend on the list, and a duel started against them. */
  async function duelWithFriend() {
    const added = await localFriends.add('k3j9x2ab');
    if (!added.ok) throw new Error('add failed');
    return localDuels.create({ category: 'mixed', level: 'mixed', opponent: { friendId: added.friend.id } });
  }
  const play = (picks: (number | null)[], ms = 5000) => picks.map((pick) => ({ pick, ms }));

  it('starts a duel with a friend, with five questions the server picked', async () => {
    const duel = await duelWithFriend();
    expect(duel).toMatchObject({ role: 'challenger', status: 'yourTurn', claimed: false, coins: 0 });
    expect(duel.opponent).toMatchObject({ kind: 'friend', id: 'k3j9x2ab' });
    expect(duel.questions).toHaveLength(5);
    expect(duel.expiresAt).toBeGreaterThan(duel.createdAt);
    // A friend may also have sent a challenge today, depending on the date, so only look for this one.
    expect((await localDuels.list()).map((d) => d.id)).toContain(duel.id);
  });

  it('refuses a challenge to someone who is not a friend, and allows an open one', async () => {
    await expect(localDuels.create({ category: 'mixed', level: 'mixed', opponent: { friendId: 'nobody12' } })).rejects.toMatchObject({ status: 404 });
    const open = await localDuels.create({ category: 'mixed', level: 'mixed', opponent: { open: true } });
    expect(open.opponent).toEqual({ kind: 'open' });
  });

  it('scores the turn on the server: 100 plus a speed bonus, nothing for a miss or a timeout', async () => {
    const duel = await duelWithFriend();
    const done = await localDuels.submitTurn(duel.id, [{ pick: 0, ms: 0 }, { pick: 0, ms: 15_000 }, { pick: 2, ms: 1000 }, { pick: null, ms: 15_000 }, { pick: 0, ms: 7500 }]);
    expect(done.mine?.map((a) => a.mark)).toEqual(['correct', 'correct', 'wrong', 'timeout', 'correct']);
    expect(done.mine?.map((a) => a.points)).toEqual([150, 100, 0, 0, 126]);
    expect(done.status).toBe('waiting');
  });

  it('accepts one turn only, and only a full one', async () => {
    const duel = await duelWithFriend();
    await expect(localDuels.submitTurn(duel.id, play([0, 0]))).rejects.toMatchObject({ status: 400, code: 'bad_turn' });
    await localDuels.submitTurn(duel.id, play([0, 0, 0, 0, 0]));
    await expect(localDuels.submitTurn(duel.id, play([0, 0, 0, 0, 0]))).rejects.toBeInstanceOf(ApiError);
    await expect(localDuels.submitTurn('nope', play([0, 0, 0, 0, 0]))).rejects.toMatchObject({ status: 404 });
  });

  it("hides the opponent's answers until you have played, then pays once when it is finished", async () => {
    const duel = await duelWithFriend();
    expect(duel.theirs).toBeUndefined();
    const waiting = await localDuels.submitTurn(duel.id, play([0, 0, 0, 0, 0]));
    expect(waiting.theirs).toBeUndefined(); // the friend has not replied yet
    await expect(localDuels.claim(duel.id)).rejects.toMatchObject({ status: 409, code: 'not_finished' });

    useGame.setState({ dayOffset: 1 }); // a day later, the demo friend has replied
    const finished = (await localDuels.list()).find((d) => d.id === duel.id)!;
    expect(finished.status).toBe('finished');
    expect(finished.theirs).toHaveLength(5);

    const before = useGame.getState().coins;
    const paid = await localDuels.claim(duel.id);
    const expected = DUEL_COINS[outcome(paid.mine!, paid.theirs!)];
    expect(paid).toMatchObject({ claimed: true, coins: expected });
    expect(useGame.getState().coins).toBe(before + expected);
    await localDuels.claim(duel.id);
    expect(useGame.getState().coins).toBe(before + expected); // asking again pays nothing more
  });

  it('only lets a friend challenge you, and hides their answers until you have played', async () => {
    expect(demoIncomingDuel()).toBeNull(); // no friends, nobody to challenge you
    await localFriends.add('k3j9x2ab');
    expect(demoIncomingDuel()).not.toBeNull();
    const incoming = (await localDuels.list()).find((d) => d.role === 'challenged')!;
    expect(incoming).toMatchObject({ status: 'yourTurn', theirs: undefined });
    const played = await localDuels.submitTurn(incoming.id, play([0, 0, 0, 0, 0]));
    expect(played.theirs).toHaveLength(5);
    expect(played.status).toBe('finished');
  });

  it('joins a duel from a pasted code, once, and not your own', async () => {
    expect(await localDuels.join('nonsense')).toEqual({ ok: false, reason: 'bad_invite' });
    const mine = await localDuels.create({ category: 'mixed', level: 'mixed', opponent: { open: true } });
    const answered = await localDuels.submitTurn(mine.id, play([0, 0, 0, 0, 0]));
    expect(answered.share?.kind).toBe('challenge');
    expect(await localDuels.join(answered.share!.code)).toEqual({ ok: false, reason: 'own' });

    // A challenge from another phone: same duel shape, different id.
    const other = { ...mine, id: 'zz99', role: 'challenged' as const };
    const code = encodeDuel(other, answered.mine!, 'Hana', 'challenge');
    const joined = await localDuels.join(code);
    expect(joined).toMatchObject({ ok: true, duel: { id: 'zz99', role: 'challenged', status: 'yourTurn', opponent: { kind: 'player', name: 'Hana' } } });
    expect(await localDuels.join(code)).toEqual({ ok: false, reason: 'already' });
  });
});
