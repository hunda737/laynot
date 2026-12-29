import { normalizeLinkCode } from './codes';
import { parseReferralCode } from './referral';
import { decodeStartParam, EVENT_TARGET, type StartKind, type StartTarget } from './startParam';

/** The invite a screen was opened with, from its raw link parameter. Null when there is none or it is broken. */
export function inviteTarget(kind: StartKind, raw: string | undefined): StartTarget | null {
  if (kind === 'event') return EVENT_TARGET;
  if (!raw) return null;
  if (kind === 'room') return /^\d{4}$/.test(raw) ? { kind, code: raw } : null;
  const code = kind === 'referral' || kind === 'friend' ? parseReferralCode(raw) : normalizeLinkCode(raw);
  return code ? { kind, code } : null;
}

/**
 * The code inside what a player pasted: a Mini App link, a web link, or a whole message with the code on a
 * line of its own. Anything else comes back as typed, so the server can refuse it. The server's league and
 * duel codes are 8 lowercase characters; the on-phone fake's codes are longer and it reads messages itself.
 */
export function inviteFromText(kind: 'duel' | 'league', text: string): string {
  for (const [, param] of text.matchAll(/startapp=([A-Za-z0-9_-]+)/g)) {
    const target = decodeStartParam(param);
    if (target?.kind === kind) return target.code;
  }
  const web = /[?&]c=([^&\s]+)/.exec(text);
  if (web) return web[1];
  const line = text.split('\n').find((l) => /^[0-9a-z]{8}$/i.test(l.trim()));
  return (line ?? text).trim();
}
