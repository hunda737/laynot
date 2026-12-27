const TZ = 'Africa/Addis_Ababa';

const short = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const full = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  dateStyle: 'full',
  timeStyle: 'long',
});

const number = new Intl.NumberFormat('en-US');

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "26 Nov 2026, 14:05" in Addis Ababa time. */
export function formatDate(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? short.format(d) : '—';
}

/** The full date and time, for a hover title. */
export function formatDateFull(iso: string | null | undefined): string {
  const d = parse(iso);
  return d ? full.format(d) : '';
}

export function formatNumber(n: number): string {
  return number.format(n);
}

/** 92_000 -> "1m 32s", 45_000 -> "45s", 3_725_000 -> "1h 02m". For the time a player took. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function userLabel(id: number | null | undefined): string {
  return id == null ? '—' : `User #${id}`;
}

/** "Hana (User #12)", or just "User #12" when the player has no name. */
export function personLabel(name: string | null | undefined, id: number): string {
  return name ? `${name} (User #${id})` : userLabel(id);
}

/** 3000 -> "3,000 Birr" */
export function formatBirr(n: number): string {
  return `${number.format(n)} Birr`;
}

const weekDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

/** ("2026-11-16", "2026-11-22") -> "Mon 16 Nov – Sun 22 Nov". Takes calendar days, so no time zone is involved. */
export function formatWeek(weekStart: string, weekEnd: string): string {
  const fmt = (d: string) => weekDay.format(new Date(`${d}T00:00:00Z`));
  return `${fmt(weekStart)} – ${fmt(weekEnd)}`;
}
