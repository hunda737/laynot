import type { Question } from '@/data/questions';
import type {
  AddFriendResult,
  ApiDuel,
  BoardRow,
  DuelsApi,
  FriendsApi,
  FriendsSummary,
  JoinDuelResult,
  JoinLeagueResult,
  LeagueDetail,
  LeaguesApi,
  League,
} from './contracts';
import { ApiError } from './contracts';
import { request } from './http';

/** The real friends and leagues endpoints (docs/social-api-contract.md). */
export const httpFriends: FriendsApi = {
  getMine: () => request<FriendsSummary>('GET', '/v1/friends'),
  async add(code) {
    try {
      return await request<AddFriendResult>('POST', '/v1/friends', { body: { code } });
    } catch (err) {
      // A refused add is a 409 (or 404 for an unknown code) whose code says why.
      if (err instanceof ApiError && (err.status === 409 || err.status === 404 || err.status === 400)) {
        const reason = err.status === 404 ? 'unknown_code' : err.code;
        return { ok: false, reason: reason as Extract<AddFriendResult, { ok: false }>['reason'] };
      }
      throw err;
    }
  },
  remove: (id) => request<void>('DELETE', `/v1/friends/${encodeURIComponent(id)}`),
};

export const httpLeagues: LeaguesApi = {
  async list() {
    return (await request<{ leagues: League[] }>('GET', '/v1/leagues')).leagues;
  },
  create: (name) => request<League>('POST', '/v1/leagues', { body: { name } }),
  async join(invite) {
    try {
      return await request<JoinLeagueResult>('POST', '/v1/leagues/join', { body: { invite } });
    } catch (err) {
      if (err instanceof ApiError && [400, 404, 409, 410].includes(err.status)) {
        const reason = err.status === 410 ? 'closed' : err.status === 404 ? 'not_found' : err.code;
        return { ok: false, reason: reason as Extract<JoinLeagueResult, { ok: false }>['reason'] };
      }
      throw err;
    }
  },
  async get(id) {
    try {
      return await request<LeagueDetail>('GET', `/v1/leagues/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  leave: (id) => request<void>('POST', `/v1/leagues/${encodeURIComponent(id)}/leave`),
  removeMember: (id, memberId) => request<void>('DELETE', `/v1/leagues/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`),
  async board(id, period) {
    return (await request<{ entries: BoardRow[] }>('GET', `/v1/leagues/${encodeURIComponent(id)}/leaderboard`, { query: { period } })).entries;
  },
};

export const httpDuels: DuelsApi = {
  async list() {
    return (await request<{ duels: ApiDuel[] }>('GET', '/v1/duels')).duels;
  },
  questions: async (id) => (await request<{ questions: Question[] }>('GET', `/v1/duels/${encodeURIComponent(id)}/questions`)).questions,
  create: (input) => request<ApiDuel>('POST', '/v1/duels', { body: input }),
  async join(invite) {
    try {
      return { ok: true, duel: await request<ApiDuel>('POST', '/v1/duels/join', { body: { invite } }) };
    } catch (err) {
      // A refused join is a 4xx whose code is the reason.
      if (err instanceof ApiError && [400, 404, 409, 410].includes(err.status)) {
        const reason = err.status === 404 ? 'not_found' : err.status === 410 ? 'expired' : err.code;
        return { ok: false, reason: reason as Extract<JoinDuelResult, { ok: false }>['reason'] };
      }
      throw err;
    }
  },
  submitTurn: (id, answers) => request<ApiDuel>('POST', `/v1/duels/${encodeURIComponent(id)}/turn`, { body: { answers } }),
  claim: (id) => request<ApiDuel>('POST', `/v1/duels/${encodeURIComponent(id)}/claim`),
};
