import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { Language } from '@/i18n';
import { DAY_MS, dayKey, type DayKey } from '@/lib/clock';
import { DAILY_COUNT } from '@/lib/daily';
import { correctCoins, type LevelChoice } from '@/lib/difficulty';
import { FLASH_ROUND_COINS } from '@/lib/flash';
import { normalizeAnswers, type Duel, type DuelAnswer } from '@/lib/duel';
import { newLeagueId, nextJoiner, type League } from '@/lib/league';
import { AD_DAILY_CAP, applyReward, mergeMissed, STARTING_COINS } from '@/lib/economy';
import {
  DAILY_SOLVE_COINS,
  gamesDayPoints,
  PRACTICE_REWARD,
  pruneGames,
  type DayGames,
  type GameId,
  type GameRecord,
} from '@/lib/games/common';
import { FAST_REFILL_MS, gainLife, loseLife, MAX_LIVES, REFILL_MS, settleLives } from '@/lib/lives';
import { samplePlayer } from '@/lib/sample';
import { countCorrect, dailyCoins, type AnswerMark } from '@/lib/scoring';
import { applyDailyPlay, EMPTY_STREAK, type Streak } from '@/lib/streak';
import type { DesignId } from '@/designs/types';
import { API_URL } from '@/services/api/http';
import { gameStorage } from '@/services/storage';
import { useSocial } from './useSocialStore';

export type ThemePref = 'system' | 'light' | 'dark';
/** Demo plays on this phone with made-up rivals. Live talks to the server. */
export type DataSource = 'demo' | 'live';
export type { DesignId };

export interface Profile {
  name: string;
  /** Nine digits after +251. */
  phone: string;
  adult: boolean;
  joinedDay: DayKey;
}

/** One answered question. `pick` is the index into the question's choices, or null on timeout. */
export interface AnswerLog {
  questionId: string;
  pick: number | null;
  mark: AnswerMark;
  points: number;
}

export interface DailyRecord {
  day: DayKey;
  score: number;
  correct: number;
  total: number;
  answers: AnswerLog[];
  coins: number;
  streakAfter: number;
}

interface DailyProgress {
  day: DayKey;
  answers: AnswerLog[];
}

export interface TopicStat {
  rounds: number;
  answered: number;
  correct: number;
  /** Best number of correct answers in one round. */
  best: number;
}

export interface FlashStats {
  rounds: number;
  seen: number;
  known: number;
}

interface PersistedState {
  language: Language;
  themePref: ThemePref;
  /** Which look the app has (see `designs/`). Separate from light/dark. */
  designPref: DesignId;
  /** Where data comes from. Live needs a server address at build time; without one the app is always Demo. */
  dataSource: DataSource;
  onboarded: boolean;
  profile: Profile | null;
  signupPromptDismissed: boolean;
  dailyHistory: Record<DayKey, DailyRecord>;
  dailyProgress: DailyProgress | null;
  streak: Streak;
  coins: number;
  /** Keys of social rewards already paid (referrals, duels, rooms), newest first. */
  rewardsPaid: string[];
  lives: number;
  livesAnchor: number;
  ads: { day: DayKey; count: number };
  topicStats: Partial<Record<string, TopicStat>>;
  /** First result per Beat the Street episode. Replays do not overwrite it or earn coins. */
  streetResults: Record<string, { correct: number; total: number; day: DayKey }>;
  /** Ids of questions answered wrong, newest first. */
  missed: string[];
  /** Last difficulty picked for Topic Play and Flash Cards. */
  topicLevel: LevelChoice;
  /** Friend duels on this phone. Incoming demo challenges are added when first played. */
  duels: Duel[];
  /** Demo only: demo friends reply to duels within a minute. */
  fastFriends: boolean;
  /** Live Room games played, games won and best score. */
  liveStats: { played: number; wins: number; best: number };
  /** Day the sponsored free life was last claimed. */
  sponsoredRefillDay: DayKey;
  /** Private leagues on this phone, besides the built-in Friends league. */
  leagues: League[];
  /** Flash Cards: rounds finished, cards seen and cards marked "Got it" on the first try. */
  flashStats: FlashStats;
  /** Demo only: whole days added to the real clock. */
  dayOffset: number;
  /** Demo only: refill a life every minute instead of every 30. */
  fastRefill: boolean;
  /** Small banner ads on Home and the quiz screens. The demo controls can switch them off. */
  showBanners: boolean;
  /** Daily puzzles from the Games tab, by day. Only the last couple of weeks are kept. */
  gameResults: Record<DayKey, DayGames>;
  /** Mini-game rounds in progress or just ended (daily and practice), so a reload resumes them. */
  gameRounds: Record<string, { day: DayKey; state: unknown }>;
  /** Lifetime games points that counted (after the daily cap). Kept apart because old results are pruned. */
  gamesPoints: number;
}

interface Actions {
  setLanguage: (language: Language) => void;
  setThemePref: (pref: ThemePref) => void;
  setDesignPref: (pref: DesignId) => void;
  setDataSource: (source: DataSource) => void;
  setTopicLevel: (level: LevelChoice) => void;
  markOnboarded: () => void;
  recordDailyAnswer: (day: DayKey, answer: AnswerLog) => void;
  finishDaily: (day: DayKey, fillMissingWith?: string[]) => DailyRecord | null;
  signUp: (profile: Omit<Profile, 'joinedDay'>) => void;
  dismissSignupPrompt: () => void;
  loseLife: () => void;
  gainLife: () => void;
  /** Count a finished rewarded ad. Returns false when today's cap is reached. */
  consumeAd: () => boolean;
  spendCoins: (amount: number) => boolean;
  addCoins: (amount: number) => void;
  /** Pay a social reward once per key (see applyReward). Returns the coins added, zero on a repeat. */
  grantReward: (key: string, amount: number) => number;
  finishTopicRound: (category: string, answers: AnswerLog[], coins: number) => void;
  /** Returns the coins earned (zero on a replay). */
  finishStreet: (episodeId: string, answers: AnswerLog[]) => number;
  resolveMissed: (questionId: string) => void;
  /** Record a Flash Cards round. Only a round played to the end pays the flat reward. */
  finishFlashRound: (seen: number, knownFirstTry: number, completed: boolean) => number;
  /** Save your turn in the on-phone duels fake. Works for a stored duel or an incoming one not saved yet. */
  finishDuelTurn: (duel: Duel, answers: DuelAnswer[]) => Duel;
  /** Add questions the player got wrong to the review list (no repeats). */
  recordMissed: (questionIds: string[]) => void;
  demoSetFastFriends: (on: boolean) => void;
  /** Record a finished Live Room game in the stats. Its coins are paid separately through `grantReward`, keyed by the game. */
  finishLiveRoom: (score: number, rank: number) => void;
  /**
   * Record a game's daily puzzle. The first result of the day counts; a second call returns it unchanged.
   * Keeps the shared streak alive and pays coins for a solve.
   */
  finishGameDaily: (game: GameId, day: DayKey, result: { points: number; solved: boolean; grid: string }) => GameRecord;
  /** End a practice puzzle. A win gives back the staked life and pays coins. Returns the coins. */
  finishGamePractice: (won: boolean) => number;
  /** Keep where a daily mini-game stands. One round per key: a new day's replaces the old. */
  saveRound: (key: string, day: DayKey, state: unknown) => void;
  clearRound: (key: string) => void;
  /** The once-a-day sponsored life. Returns false if today's is already used. */
  claimSponsoredRefill: () => boolean;
  createLeague: (name: string) => League;
  /** Join from an invite. Returns the league, and whether it was already on this phone. */
  joinLeague: (invite: { id: string; name: string }) => { league: League; already: boolean };
  leaveLeague: (id: string) => void;
  /** Owner only: drop a demo member from one of your leagues. */
  removeLeagueMember: (id: string, memberId: string) => void;
  /** Demo: the next demo player joins a league. Returns their name. */
  demoLeagueJoin: (id: string) => string | null;
  demoEmptyLives: () => void;
  demoResetAds: () => void;
  /** Replace progress with a returning player who has a 6-day streak. Keeps language and theme. */
  demoLoadSample: () => void;
  demoSetFastRefill: (on: boolean) => void;
  demoSetBanners: (on: boolean) => void;
  demoShiftDays: (days: number) => void;
  demoResetClock: () => void;
  resetAll: () => void;
}

export type GameState = PersistedState & Actions;

const initialState = (): PersistedState => ({
  language: 'en',
  themePref: 'dark',
  designPref: 'classic',
  dataSource: API_URL ? 'live' : 'demo',
  onboarded: false,
  profile: null,
  signupPromptDismissed: false,
  dailyHistory: {},
  dailyProgress: null,
  streak: EMPTY_STREAK,
  coins: STARTING_COINS,
  rewardsPaid: [],
  lives: MAX_LIVES,
  livesAnchor: 0,
  ads: { day: '', count: 0 },
  topicStats: {},
  streetResults: {},
  missed: [],
  topicLevel: 'mixed',
  leagues: [],
  duels: [],
  fastFriends: false,
  liveStats: { played: 0, wins: 0, best: 0 },
  sponsoredRefillDay: '',
  flashStats: { rounds: 0, seen: 0, known: 0 },
  dayOffset: 0,
  fastRefill: false,
  showBanners: true,
  gameResults: {},
  gamesPoints: 0,
  gameRounds: {},
});

export const refillMsOf = (s: Pick<PersistedState, 'fastRefill'>) => (s.fastRefill ? FAST_REFILL_MS : REFILL_MS);

const wrongIds = (answers: AnswerLog[]) => answers.filter((a) => a.mark !== 'correct').map((a) => a.questionId);

export const useGame = create<GameState>()(
  persist(
    (set, get) => ({
      ...initialState(),

      setLanguage: (language) => set({ language }),
      setThemePref: (themePref) => set({ themePref }),
      setDesignPref: (designPref) => set({ designPref }),
      setDataSource: (dataSource) => set({ dataSource: dataSource === 'live' && !API_URL ? 'demo' : dataSource }),
      setTopicLevel: (topicLevel) => set({ topicLevel }),
      markOnboarded: () => set({ onboarded: true }),

      recordDailyAnswer: (day, answer) => {
        const { dailyProgress, dailyHistory } = get();
        if (dailyHistory[day]) return;
        const answers = dailyProgress?.day === day ? dailyProgress.answers : [];
        if (answers.some((a) => a.questionId === answer.questionId)) return;
        set({ dailyProgress: { day, answers: [...answers, answer] }, onboarded: true });
      },

      /**
       * Close today's attempt. Questions in `fillMissingWith` that were never answered
       * are recorded as timeouts, which is what happens when a player leaves early.
       */
      finishDaily: (day, fillMissingWith = []) => {
        const { dailyProgress, dailyHistory, streak, coins, missed } = get();
        if (dailyHistory[day]) return dailyHistory[day];
        const answers = dailyProgress?.day === day ? [...dailyProgress.answers] : [];
        for (const id of fillMissingWith) {
          if (!answers.some((a) => a.questionId === id)) {
            answers.push({ questionId: id, pick: null, mark: 'timeout', points: 0 });
          }
        }
        if (answers.length === 0) {
          set({ dailyProgress: null });
          return null;
        }
        const nextStreak = applyDailyPlay(streak, day);
        const correct = countCorrect(answers.map((a) => a.mark));
        const earned = dailyCoins(correctCoins(answers), nextStreak.current);
        const record: DailyRecord = {
          day,
          score: answers.reduce((sum, a) => sum + a.points, 0),
          correct,
          total: Math.max(DAILY_COUNT, answers.length),
          answers,
          coins: earned,
          streakAfter: nextStreak.current,
        };
        set({
          dailyHistory: { ...dailyHistory, [day]: record },
          dailyProgress: null,
          streak: nextStreak,
          coins: coins + earned,
          missed: mergeMissed(missed, wrongIds(answers)),
          onboarded: true,
        });
        return record;
      },

      loseLife: () => {
        const s = get();
        const next = loseLife({ lives: s.lives, anchor: s.livesAnchor }, nowTs(), refillMsOf(s));
        set({ lives: next.lives, livesAnchor: next.anchor });
      },
      gainLife: () => {
        const s = get();
        const next = gainLife({ lives: s.lives, anchor: s.livesAnchor }, nowTs(), refillMsOf(s));
        set({ lives: next.lives, livesAnchor: next.anchor });
      },

      consumeAd: () => {
        const today = todayKey();
        const { ads } = get();
        const count = ads.day === today ? ads.count : 0;
        if (count >= AD_DAILY_CAP) return false;
        set({ ads: { day: today, count: count + 1 } });
        return true;
      },

      spendCoins: (amount) => {
        if (get().coins < amount) return false;
        set((s) => ({ coins: s.coins - amount }));
        return true;
      },
      addCoins: (amount) => set((s) => ({ coins: s.coins + amount })),
      grantReward: (key, amount) => {
        const { paid, coins } = applyReward(get().rewardsPaid, key, amount);
        if (coins > 0) set((s) => ({ rewardsPaid: paid, coins: s.coins + coins }));
        return coins;
      },

      finishTopicRound: (category, answers, coins) => {
        const { topicStats, missed } = get();
        const prev = topicStats[category] ?? { rounds: 0, answered: 0, correct: 0, best: 0 };
        const correct = answers.filter((a) => a.mark === 'correct').length;
        set((s) => ({
          topicStats: {
            ...topicStats,
            [category]: {
              rounds: prev.rounds + 1,
              answered: prev.answered + answers.length,
              correct: prev.correct + correct,
              best: Math.max(prev.best, correct),
            },
          },
          coins: s.coins + coins,
          missed: mergeMissed(missed, wrongIds(answers)),
        }));
      },

      finishStreet: (episodeId, answers) => {
        const { streetResults, missed, coins } = get();
        const correct = answers.filter((a) => a.mark === 'correct').length;
        const firstTime = !streetResults[episodeId];
        const earned = firstTime ? correctCoins(answers) : 0;
        set({
          streetResults: firstTime
            ? { ...streetResults, [episodeId]: { correct, total: answers.length, day: todayKey() } }
            : streetResults,
          coins: coins + earned,
          missed: mergeMissed(missed, wrongIds(answers)),
        });
        return earned;
      },

      resolveMissed: (questionId) => set((s) => ({ missed: s.missed.filter((id) => id !== questionId) })),

      finishFlashRound: (seen, knownFirstTry, completed) => {
        const earned = completed ? FLASH_ROUND_COINS : 0;
        set((s) => ({
          flashStats: {
            rounds: s.flashStats.rounds + 1,
            seen: s.flashStats.seen + seen,
            known: s.flashStats.known + knownFirstTry,
          },
          coins: s.coins + earned,
        }));
        return earned;
      },

      finishDuelTurn: (duel, answers) => {
        const done: Duel = { ...duel, mine: normalizeAnswers(answers), mineAt: nowTs() };
        const wrong = answers.flatMap((a, i) => (a.mark === 'correct' ? [] : [duel.questions[i]]));
        set((s) => ({
          duels: s.duels.some((d) => d.id === duel.id) ? s.duels.map((d) => (d.id === duel.id ? done : d)) : [done, ...s.duels],
          missed: mergeMissed(s.missed, wrong),
        }));
        return done;
      },
      recordMissed: (ids) => set((s) => ({ missed: mergeMissed(s.missed, ids) })),
      demoSetFastFriends: (fastFriends) => set({ fastFriends }),

      finishLiveRoom: (score, rank) =>
        set((s) => ({
          liveStats: { played: s.liveStats.played + 1, wins: s.liveStats.wins + (rank === 1 ? 1 : 0), best: Math.max(s.liveStats.best, score) },
        })),

      finishGameDaily: (game, day, result) => {
        const { gameResults, streak, coins, gamesPoints } = get();
        const existing = gameResults[day]?.[game];
        if (existing) return existing;
        const nextStreak = applyDailyPlay(streak, day);
        const earned = result.solved ? DAILY_SOLVE_COINS : 0;
        const record: GameRecord = { ...result, coins: earned, streakAfter: nextStreak.current };
        const dayAfter: DayGames = { ...gameResults[day], [game]: record };
        set({
          gameResults: pruneGames({ ...gameResults, [day]: dayAfter }, day),
          gamesPoints: gamesPoints + gamesDayPoints(dayAfter) - gamesDayPoints(gameResults[day]),
          streak: nextStreak,
          coins: coins + earned,
          onboarded: true,
        });
        return record;
      },

      saveRound: (key, day, state) => set((s) => ({ gameRounds: { ...s.gameRounds, [key]: { day, state } } })),

      clearRound: (key) =>
        set((s) => {
          const gameRounds = { ...s.gameRounds };
          delete gameRounds[key];
          return { gameRounds };
        }),

      finishGamePractice: (won) => {
        if (!won) return 0;
        get().gainLife();
        set((s) => ({ coins: s.coins + PRACTICE_REWARD }));
        return PRACTICE_REWARD;
      },

      claimSponsoredRefill: () => {
        const today = todayKey();
        if (get().sponsoredRefillDay === today) return false;
        get().gainLife();
        set({ sponsoredRefillDay: today });
        return true;
      },

      createLeague: (name) => {
        const league: League = { id: newLeagueId(), name: name.trim(), mine: true, joinedDay: todayKey(), extra: [] };
        set((s) => ({ leagues: [...s.leagues, league] }));
        return league;
      },
      joinLeague: (invite) => {
        const existing = get().leagues.find((l) => l.id === invite.id);
        if (existing) return { league: existing, already: true };
        const league: League = { ...invite, mine: false, joinedDay: todayKey(), extra: [] };
        set((s) => ({ leagues: [...s.leagues, league] }));
        return { league, already: false };
      },
      leaveLeague: (id) => set((s) => ({ leagues: s.leagues.filter((l) => l.id !== id) })),
      removeLeagueMember: (id, memberId) =>
        set((s) => ({
          leagues: s.leagues.map((l) => (l.id === id && l.mine ? { ...l, removed: [...(l.removed ?? []), memberId] } : l)),
        })),
      demoLeagueJoin: (id) => {
        const league = get().leagues.find((l) => l.id === id);
        if (!league) return null;
        const bot = nextJoiner(id, league.extra);
        if (!bot) return null;
        set((s) => ({ leagues: s.leagues.map((l) => (l.id === id ? { ...l, extra: [...l.extra, bot.id] } : l)) }));
        return bot.name;
      },

      demoEmptyLives: () => set({ lives: 0, livesAnchor: nowTs() }),
      demoResetAds: () => set({ ads: { day: '', count: 0 } }),
      demoLoadSample: () => {
        const { language, themePref, designPref, dataSource, dayOffset, fastRefill, fastFriends, showBanners } = get();
        set({
          ...initialState(),
          language,
          themePref,
          designPref,
          dataSource,
          dayOffset,
          fastRefill,
          fastFriends,
          showBanners,
          ...samplePlayer(todayKey(), nowTs()),
        });
      },
      demoSetFastRefill: (on) => {
        // Settle at the old speed, then restart the countdown at the new one.
        const s = get();
        const now = nowTs();
        const v = settleLives({ lives: s.lives, anchor: s.livesAnchor }, now, refillMsOf(s));
        set({ fastRefill: on, lives: v.lives, livesAnchor: now });
      },

      demoSetBanners: (showBanners) => set({ showBanners }),

      signUp: (profile) =>
        set({ profile: { ...profile, joinedDay: dayKey(nowTs()) }, signupPromptDismissed: true }),
      dismissSignupPrompt: () => set({ signupPromptDismissed: true }),

      demoShiftDays: (days) => set((s) => ({ dayOffset: s.dayOffset + days })),
      demoResetClock: () => set({ dayOffset: 0 }),

      resetAll: () => {
        const { language, themePref, designPref, dataSource } = get();
        set({ ...initialState(), language, themePref, designPref, dataSource });
        useSocial.getState().reset();
      },
    }),
    {
      name: 'laynot-game',
      version: 4,
      storage: createJSONStorage(gameStorage),
      // New keys get their defaults from the shallow merge. Version 2 changed the
      // question pool, so a half-played daily from before would no longer match.
      // Version 3 made dark the default: 'system' was the old default, so it moves too. A picked 'light' stays.
      // Version 4 made Classic the default design. Sketch was the old one, so it moves once; picking it again keeps it.
      migrate: (persisted, version) => {
        const state = { ...((persisted ?? {}) as Partial<PersistedState>) };
        if (version < 2) state.dailyProgress = null;
        if (version < 3 && state.themePref === 'system') state.themePref = 'dark';
        if (version < 4) state.designPref = 'classic';
        return state;
      },
    },
  ),
);

/** The current time, moved forward by the demo day offset. */
export function nowTs(): number {
  return Date.now() + useGame.getState().dayOffset * DAY_MS;
}

export function todayKey(): DayKey {
  return dayKey(nowTs());
}
