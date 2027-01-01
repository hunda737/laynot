import { t } from './messages.js';
import { dailyNumber, daysBetween } from './shared.js';
import { localParts } from './time.js';

/** A reminder goes out in the hour a player chose and the two after it; later than that, today is skipped. */
export const REMIND_WINDOW_HOURS = 3;

/** Could this player be reminded right now, whatever they have played? */
function isRemindTime(user, now) {
  if (!user.started || user.status !== 'active' || !user.remind_on) return false;
  const local = localParts(now, user.tz_offset);
  if (user.last_reminder_day === local.day) return false;
  return local.hour >= user.remind_hour && local.hour < user.remind_hour + REMIND_WINDOW_HOURS;
}

/** The bot's record of a player, with what the Go API says they have played. */
function withStats(user, stats) {
  const last = stats?.lastDay ?? null;
  // Playing again starts the comeback messages over.
  const returned = last && user.last_reminder_day && last >= user.last_reminder_day;
  return { ...user, last_played_day: last, streak: stats?.current ?? 0, nudges: returned ? 0 : user.nudges };
}

/**
 * Which reminder, if any, this player should get right now:
 *   streak     played yesterday and has a streak of 2 or more: "ends at midnight"
 *   nudge      the usual daily reminder (1 or 2 days since the last play)
 *   comeback3  one message after 3 days away
 *   comeback7  one message after a week, then silence until they play again
 * At most one reminder a day, and none to someone who already played today.
 */
export function reminderKind(user, now) {
  if (!isRemindTime(user, now)) return null;
  const local = localParts(now, user.tz_offset);
  if (user.last_played_day === local.day) return null;

  const since = user.last_played_day ?? localParts(user.joined_at, user.tz_offset).day;
  const gap = daysBetween(since, local.day);
  if (gap < 0) return null;

  if (user.streak >= 2 && user.last_played_day && gap === 1) return 'streak';
  if (gap >= 7) return user.nudges < 2 ? 'comeback7' : null;
  if (gap >= 3) return user.nudges < 1 ? 'comeback3' : null;
  return 'nudge';
}

const NUDGE_LEVEL = { comeback3: 1, comeback7: 2 };

export function dueReminders(users, now) {
  const due = [];
  for (const user of users) {
    const kind = reminderKind(user, now);
    if (kind) due.push({ user, kind });
  }
  return due;
}

/** Send every reminder that is due. Returns how many were sent. */
export async function runReminders({ db, notifier, now, dailyShown = async () => true, playStats = async () => undefined }) {
  let sent = 0;
  let users = db.reminderCandidates().filter((u) => isRemindTime(u, now));
  if (users.length === 0) return 0;
  const stats = await playStats(users.map((u) => u.id));
  // The API is set up but not answering: wait for it rather than tell a player something wrong.
  if (stats === null) return 0;
  if (stats) users = users.map((u) => withStats(u, stats.get(u.id)));
  const due = dueReminders(users, now);
  // Every reminder is about the Daily Challenge, so there are none while an admin has it hidden.
  if (due.length === 0 || !(await dailyShown())) return 0;
  for (const { user, kind } of due) {
    const local = localParts(now, user.tz_offset);
    // Mark first: if sending fails or the server restarts, this player is not messaged twice.
    db.markReminded(user.id, local.day, Math.max(user.nudges, NUDGE_LEVEL[kind] ?? 0));
    const text = t(user.lang, kind, { n: dailyNumber(local.day), streak: user.streak });
    if ((await notifier.toUser(user, text)) === 'sent') sent++;
  }
  return sent;
}

/** Check once a minute. Returns a function that stops it. */
export function startReminders({ db, notifier, dailyShown, playStats, now = Date.now, intervalMs = 60_000 }) {
  const tick = () => runReminders({ db, notifier, dailyShown, playStats, now: now() }).catch((e) => console.error('Reminders failed:', e.message));
  const timer = setInterval(tick, intervalMs);
  void tick();
  return () => clearInterval(timer);
}
