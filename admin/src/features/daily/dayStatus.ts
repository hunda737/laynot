import type { DayStatus, DayView, ScheduleDay } from '@/api/types';
import type { Tone } from '@/components/Badge';

/** "Sat 28 Nov", from a YYYY-MM-DD day. Calendar days have no time zone, so this reads it as UTC. */
export function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** What to call a day: played days are frozen, approved days are ready, the rest still need an editor. */
export function statusBadge(d: Pick<ScheduleDay | DayView, 'frozen' | 'attempts'> & { status: DayStatus }): { label: string; tone: Tone } {
  if (d.frozen) return { label: d.attempts > 0 ? 'Played' : 'Past', tone: 'blue' };
  switch (d.status) {
    case 'approved':
      return { label: 'Approved', tone: 'green' };
    case 'draft':
      return { label: 'Draft', tone: 'amber' };
    default:
      return { label: 'Empty', tone: 'slate' };
  }
}

/** Players see "unavailable" for a day that isn't approved. Worth shouting about for today and tomorrow. */
export function playersWillSeeUnavailable(d: Pick<ScheduleDay | DayView, 'frozen'> & { status: DayStatus; day: string }, today: string, tomorrow: string): boolean {
  return !d.frozen && d.status !== 'approved' && (d.day === today || d.day === tomorrow);
}
