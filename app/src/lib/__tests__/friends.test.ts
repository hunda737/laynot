import { BOTS } from '@/data/players';
import { incomingDuels, incomingNow } from '../duel';
import { botForCode, checkAddFriend, FRIENDS_MAX, nextDemoFriend } from '../friends';
import { FRIENDS_LEAGUE_ID, leagueMembers } from '../league';

const base = { ownCode: 'mycode123', friendIds: [] as string[], code: 'k3j9x2ab' };

describe('checkAddFriend', () => {
  it('accepts a new friend code', () => {
    expect(checkAddFriend(base)).toBeNull();
  });
  it('refuses malformed codes, your own code and duplicates', () => {
    expect(checkAddFriend({ ...base, code: 'ab' })).toEqual({ ok: false, reason: 'bad_code' });
    expect(checkAddFriend({ ...base, code: 'mycode123' })).toEqual({ ok: false, reason: 'self' });
    expect(checkAddFriend({ ...base, friendIds: ['k3j9x2ab'] })).toEqual({ ok: false, reason: 'already' });
  });
  it('refuses a full list', () => {
    const ids = Array.from({ length: FRIENDS_MAX }, (_, i) => `friend${String(i).padStart(4, '0')}`);
    expect(checkAddFriend({ ...base, friendIds: ids })).toEqual({ ok: false, reason: 'full' });
  });
});

describe('demo players for friends', () => {
  it('gives the same player for the same code', () => {
    expect(botForCode('k3j9x2ab', [])?.id).toBe(botForCode('k3j9x2ab', [])?.id);
  });
  it('skips players that are already friends', () => {
    const first = botForCode('k3j9x2ab', [])!;
    const second = botForCode('k3j9x2ab', [first.id])!;
    expect(second.id).not.toBe(first.id);
  });
  it('runs out only when every demo player is taken', () => {
    expect(botForCode('k3j9x2ab', BOTS.map((b) => b.id))).toBeUndefined();
  });
  it('offers the built-in friend players first for the demo control', () => {
    expect(nextDemoFriend([])?.friend).toBe(true);
    const friends = BOTS.filter((b) => b.friend).map((b) => b.id);
    expect(nextDemoFriend(friends)?.friend).not.toBe(true);
  });
});

describe('leagueMembers with removed players', () => {
  it('drops removed members, including ones added later', () => {
    const all = leagueMembers('ab12');
    const gone = all[0].id;
    expect(leagueMembers('ab12', [], [gone]).map((b) => b.id)).not.toContain(gone);
    expect(leagueMembers('ab12', [], [gone])).toHaveLength(all.length - 1);
    expect(leagueMembers(FRIENDS_LEAGUE_ID, [], ['bot-1']).map((b) => b.id)).not.toContain('bot-1');
  });
});

describe('incoming duels come only from friends', () => {
  it('makes none without friends, and only from the given friends', () => {
    const day = '2026-11-14';
    expect(incomingDuels(day, [])).toEqual([]);
    expect(incomingNow(day, Date.parse('2026-11-14T23:00:00'), [])).toEqual([]);
    const friends = BOTS.filter((b) => b.friend).slice(0, 2);
    for (const duel of incomingDuels(day, friends)) {
      expect(friends.map((b) => b.id)).toContain(duel.opponent.kind === 'bot' ? duel.opponent.botId : '');
    }
    expect(incomingDuels(day, friends).length).toBeLessThanOrEqual(2);
  });
});
