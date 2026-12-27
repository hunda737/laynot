import { useMemo } from 'react';

import { dayKey } from '@/lib/clock';
import type { BoardEntry, Period } from '@/lib/leaderboard';
import { getApi, type BoardPeriod, type BoardRow, type FriendsSummary, type League, type LeagueDetail } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import { useApiData, type ApiData } from './useApiData';
import { useYouInput } from './useBoard';
import { useNow } from './useNow';

/** The player's friend code and friends. Reloads when the fake's friend list changes. */
export function useFriends(): ApiData<FriendsSummary> {
  const friends = useSocial((s) => s.friends);
  return useApiData('friends', () => getApi().friends.getMine(), { tick: friends });
}

/** The leagues the player is in. Reloads when the fake's league list changes. */
export function useLeagues(): ApiData<League[]> {
  const leagues = useGame((s) => s.leagues);
  return useApiData('leagues', () => getApi().leagues.list(), { tick: leagues });
}

export type MissingLeague = { missing: true };

/** One league and its members. The data is `{ missing: true }` when the league doesn't exist (any more). */
export function useLeagueDetail(id: string | undefined): ApiData<LeagueDetail | MissingLeague> {
  const leagues = useGame((s) => s.leagues);
  return useApiData(
    `league:${id}`,
    async (): Promise<LeagueDetail | MissingLeague> => (id ? ((await getApi().leagues.get(id)) ?? { missing: true }) : { missing: true }),
    { enabled: !!id, tick: leagues },
  );
}

const toEntry = (r: BoardRow, youName: string): BoardEntry => ({
  id: r.id,
  name: r.me ? youName : r.name,
  city: r.city,
  score: r.score,
  daysPlayed: r.daysPlayed,
  rank: r.rank,
  isYou: r.me,
});

/**
 * A league's board (the Friends league is id `friends`). It reloads every minute and when
 * your own results, friends or leagues change, so a Daily you just finished shows up.
 */
export function useLeagueBoard(leagueId: string, period: Period | 'lastWeek', enabled = true) {
  const now = useNow(60_000);
  const hour = dayKey(now) + ':' + new Date(now).getHours();
  const you = useYouInput();
  const friends = useSocial((s) => s.friends);
  const leagues = useGame((s) => s.leagues);
  // One stable value that changes only when something the board depends on does.
  const tick = useMemo(() => ({ hour, you, friends, leagues }), [hour, you, friends, leagues]);
  const api = useApiData<BoardRow[]>(`board:${leagueId}:${period}`, () => getApi().leagues.board(leagueId, period as BoardPeriod), { enabled, tick });
  const board = useMemo(() => (api.data ? api.data.map((r) => toEntry(r, you.name)) : null), [api.data, you.name]);
  return { board, loading: api.loading, failed: api.failed, refresh: api.refresh };
}
