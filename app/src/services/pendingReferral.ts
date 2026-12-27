import { getApi, serverConfigured, wantsLive } from '@/services/api';
import { ApiError } from '@/services/api/contracts';
import { gameStorage } from '@/services/storage';
import { useSession } from '@/store/useSessionStore';

const KEY = 'laynot-pending-referral';

let claiming: Promise<void> | null = null;

/**
 * Remember who invited this player. With a server the code is saved first and claimed once the player is
 * signed in, so a slow sign-in, a lost connection or a restart can't lose it. In Demo it goes to the fake.
 */
export async function rememberReferral(code: string): Promise<void> {
  if (serverConfigured) await gameStorage().setItem(KEY, code);
  if (wantsLive()) return claimPendingReferral();
  await getApi()
    .referrals.claim(code)
    .catch(() => {});
}

/** Claim the saved code if there is one and the player is signed in. Call it whenever that may have changed. */
export function claimPendingReferral(): Promise<void> {
  claiming ??= claim().finally(() => {
    claiming = null;
  });
  return claiming;
}

async function claim(): Promise<void> {
  const ready = () => wantsLive() && useSession.getState().status === 'ready';
  if (!ready()) return;
  const code = await gameStorage().getItem(KEY);
  if (!code || !ready()) return;
  try {
    // A refusal (your own code, not a new player...) is an answer too: it won't change by asking again.
    await getApi().referrals.claim(code);
  } catch (e) {
    const final = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 429;
    if (!final) return; // Kept for the next launch or sign-in.
  }
  // A newer invite may have been saved while this one was on its way.
  if ((await gameStorage().getItem(KEY)) === code) await gameStorage().removeItem(KEY);
}
