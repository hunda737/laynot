import { changedFields, waitForPhone, type ProfileEdits } from '@/lib/completeProfile';
import { useSession } from '@/store/useSessionStore';
import { fetchMe, updateMe } from './api/auth';
import type { Me } from './api/contracts';
import { requestTelegramContact } from './telegram';

/** saved: done. declined / unsupported / pending: name and 18+ are saved, the phone is not (yet). */
export type ShareResult = 'saved' | 'declined' | 'unsupported' | 'pending';

/** Save the name and 18+ on the signed-in account. Returns what was changed. Throws when the server can't be reached. */
export async function saveDetails(user: Me, form: { name: string; adult: boolean }): Promise<ProfileEdits> {
  const edits = changedFields(user, form);
  if (Object.keys(edits).length > 0) useSession.setState({ user: await updateMe(edits) });
  return edits;
}

/**
 * Ask Telegram for the player's number and wait for it to reach their account. `edits` are the changes
 * made on this screen: if the number moved the player onto an older phone account, they are saved there too.
 */
export async function sharePhone(user: Me, edits: ProfileEdits, wait: Parameters<typeof waitForPhone>[1] = {}): Promise<ShareResult> {
  const answer = await requestTelegramContact();
  if (answer !== 'shared') return answer;
  let fresh = await waitForPhone(fetchMe, wait);
  if (!fresh) return 'pending';
  if (fresh.id !== user.id && Object.keys(edits).length > 0) {
    // The number is in either way, so a failure here must not look like a failed share.
    fresh = await updateMe(edits).catch(() => fresh as Me);
  }
  useSession.setState({ user: fresh });
  return 'saved';
}
