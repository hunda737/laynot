import { parseDayKey } from '@/lib/clock';
import { dayScores } from '@/lib/games/common';
import { buildBoard, lastWeekBoard, YOU_ID, type YouInput } from '@/lib/leaderboard';
import { decodeLeague, encodeLeague, FRIENDS_LEAGUE_ID, leagueMembers, type League as StoredLeague } from '@/lib/league';
import { nowTs, todayKey, useGame } from '@/store/useGameStore';
import type { BoardRow, LeagueDetail, LeagueMember, LeaguesApi, League } from '../contracts';
import { friendBots } from './friends';

/** What the board calls the player when they have not signed up. The app swaps in the translated word. */
const YOU_NAME = 'You';

const memberBots = (l: StoredLeague) => leagueMembers(l.id, l.extra, l.removed);

const toLeague = (l: StoredLeague): League => ({
  id: l.id,
  name: l.name,
  invite: encodeLeague(l),
  owner: l.mine,
  memberCount: memberBots(l).length + 1,
  joinedAt: parseDayKey(l.joinedDay).getTime(),
});

function youInput(): YouInput {
  const s = useGame.getState();
  return { name: s.profile?.name ?? YOU_NAME, city: '', scores: dayScores(s.dailyHistory, s.gameResults) };
}

/**
 * The leagues server, played by the phone. Members other than the player are demo players
 * chosen from the league id, so two phones that join the same invite see the same people
 * (though not each other's real scores: that needs a server).
 */
export const localLeagues: LeaguesApi = {
  async list() {
    return useGame.getState().leagues.map(toLeague);
  },

  async create(name) {
    return toLeague(useGame.getState().createLeague(name));
  },

  async join(invite) {
    const decoded = decodeLeague(invite);
    if (!decoded) return { ok: false, reason: 'bad_invite' };
    const { league, already } = useGame.getState().joinLeague(decoded);
    return { ok: true, league: toLeague(league), already };
  },

  async get(id) {
    const s = useGame.getState();
    const league = s.leagues.find((l) => l.id === id);
    if (!league) return null;
    const you: LeagueMember = { id: YOU_ID, name: s.profile?.name ?? YOU_NAME, city: '', you: true, owner: league.mine };
    const others: LeagueMember[] = memberBots(league).map((b) => ({ id: b.id, name: b.name, city: b.city, you: false, owner: false }));
    const detail: LeagueDetail = { league: toLeague(league), members: [you, ...others] };
    return detail;
  },

  async leave(id) {
    useGame.getState().leaveLeague(id);
  },

  async removeMember(id, memberId) {
    useGame.getState().removeLeagueMember(id, memberId);
  },

  async board(id, period) {
    const s = useGame.getState();
    const league = s.leagues.find((l) => l.id === id);
    const members = id === FRIENDS_LEAGUE_ID ? friendBots() : league ? memberBots(league) : [];
    const now = nowTs();
    const today = todayKey();
    const you = youInput();
    const rows =
      period === 'lastWeek'
        ? lastWeekBoard(members, today, you)
        : buildBoard({ members, period, today, hour: new Date(now).getHours(), you });
    return rows.map<BoardRow>((r) => ({ id: r.id, name: r.name, city: r.city, score: r.score, daysPlayed: r.daysPlayed, rank: r.rank, me: r.isYou }));
  },
};
