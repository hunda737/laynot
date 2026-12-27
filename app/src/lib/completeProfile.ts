/** What a Telegram player can still add to their account. */
export interface ProfileGaps {
  phone: boolean;
  adult: boolean;
}

export function profileGaps(user: { phone: string | null; adult: boolean } | null): ProfileGaps {
  return { phone: !!user && !user.phone, adult: !!user && !user.adult };
}

/** Playing inside Telegram needs a phone number: until the account has one, only the request for it shows. */
export function mustSharePhone(live: boolean, telegram: boolean, user: { phone: string | null } | null): boolean {
  return live && telegram && !!user && !user.phone;
}

/** The part of the profile the player can edit. The phone is not here: it only ever comes from Telegram. */
export interface ProfileEdits {
  displayName?: string;
  adult?: boolean;
}

/** Only what differs from the account, so saving never overwrites something the player did not touch. */
export function changedFields(user: { displayName: string; adult: boolean }, form: { name: string; adult: boolean }): ProfileEdits {
  const name = form.name.trim();
  return {
    ...(name !== user.displayName ? { displayName: name } : {}),
    ...(form.adult !== user.adult ? { adult: form.adult } : {}),
  };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The number travels Telegram → bot → server, so after the player agrees, ask the server until it is
 * there. Null when it has not arrived in time or `stopped` says to give up. A failed check is just tried again.
 */
export async function waitForPhone<U extends { phone: string | null }>(
  fetchUser: () => Promise<U>,
  { tries = 20, everyMs = 1500, sleep = defaultSleep, stopped = () => false }: { tries?: number; everyMs?: number; sleep?: (ms: number) => Promise<void>; stopped?: () => boolean } = {},
): Promise<U | null> {
  for (let i = 0; i < tries && !stopped(); i++) {
    if (i > 0) await sleep(everyMs);
    try {
      const user = await fetchUser();
      if (user.phone) return user;
    } catch {
      // Offline for a moment, or the session is moving to the merged account.
    }
  }
  return null;
}
