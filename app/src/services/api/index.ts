import type { Api } from './contracts';
import { API_URL } from './http';
import { RELEASE } from '@/lib/release';
import { localDuels } from './local/duels';
import { localFriends } from './local/friends';
import { localLeagues } from './local/leagues';
import { localReferrals } from './local/referrals';
import { localRooms } from './local/roomServer';
import { httpReferrals } from './referralsHttp';
import { httpRooms } from './roomsHttp';
import { httpDuels, httpFriends, httpLeagues } from './socialHttp';
import { useGame } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';

export * from './contracts';

/** A server address was set at build time, so Live is possible. */
export const serverConfigured = API_URL !== undefined;

/** A release build is always Live, whatever this phone had stored. */
export const liveOnly = serverConfigured && RELEASE;

const local: Api = { referrals: localReferrals, friends: localFriends, leagues: localLeagues, duels: localDuels, rooms: localRooms };
const http: Api = { referrals: httpReferrals, friends: httpFriends, leagues: httpLeagues, duels: httpDuels, rooms: httpRooms };

/** The player chose Live and a server is configured. Says nothing about being signed in. */
export function wantsLive(): boolean {
  return serverConfigured && (liveOnly || useGame.getState().dataSource === 'live');
}

/** `wantsLive` for components. */
export function useWantsLive(): boolean {
  return useGame((s) => serverConfigured && (liveOnly || s.dataSource === 'live'));
}

/**
 * Live data is in use: the player chose Live and has not been left signed out. Signing up is optional,
 * so until the player does, solo games play on this phone exactly as in Demo. Read at call time.
 */
export function isLive(): boolean {
  return wantsLive() && useSession.getState().status !== 'signedOut';
}

/** `isLive` for components: re-renders when the player switches or signs in or out. */
export function useIsLive(): boolean {
  const wants = useWantsLive();
  return useSession((s) => wants && s.status !== 'signedOut');
}

/**
 * The API the app talks to: the real server in Live mode, else the on-phone fake. Signed out in Live is
 * still the server: the fake would call a real invite invalid and lose a referral. `RequireSignIn` keeps
 * those screens closed until there is an account.
 */
export function getApi(): Api {
  return wantsLive() ? http : local;
}
