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

export function userLabel(id: number | null | undefined): string {
  return id == null ? '—' : `User #${id}`;
}
