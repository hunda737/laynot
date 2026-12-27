import { create } from 'zustand';

import type { DayGames, GameId, GameRecord } from '@/lib/games/common';
import type { GamesState } from '@/services/api/contracts';
import { fetchGames } from '@/services/api/core';
import { applyWallet } from './useWalletStore';

/**
 * Live mode's mini-game results for the server's day. Not saved: the server keeps them. The
 * emoji `grid` for the share card is only known on this phone, so it is kept for the session.
 */
interface LiveGamesState {
  /** The server's day, or '' until read. */
  day: string;
  games: DayGames;
  /** Counted points today (after the cap). */
  pointsToday: number;
  loaded: boolean;
  /** A practice puzzle in progress: its id and which game it was staked on. */
  practice: { id: number; game: string } | null;
  apply: (state: GamesState) => void;
  setRecord: (day: string, game: GameId, record: GameRecord) => void;
  setPractice: (p: { id: number; game: string } | null) => void;
  refresh: () => Promise<void>;
  clear: () => void;
}

const empty = { day: '', games: {} as DayGames, pointsToday: 0, loaded: false, practice: null };

export const useLiveGames = create<LiveGamesState>()((set, get) => ({
  ...empty,
  apply: (s) => {
    const prev = get();
    const games: DayGames = {};
    for (const g of s.games) {
      if (!g.played) continue;
      const id = g.id as GameId;
      // Keep this session's share grid if the same day's result is already known.
      const kept = prev.day === s.day ? prev.games[id]?.grid : undefined;
      games[id] = { points: g.points, solved: g.solved, grid: kept ?? '', coins: g.coins, streakAfter: 0 };
    }
    set({ day: s.day, games, pointsToday: s.pointsToday, loaded: true });
    applyWallet(s.wallet);
  },
  setRecord: (day, game, record) => set((s) => ({ day, games: { ...(s.day === day ? s.games : {}), [game]: record } })),
  setPractice: (practice) => set({ practice }),
  refresh: async () => {
    try {
      get().apply(await fetchGames());
    } catch {
      // Keep what we have.
    }
  },
  clear: () => set({ ...empty }),
}));
