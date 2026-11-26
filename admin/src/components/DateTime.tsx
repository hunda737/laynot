import { formatDate, formatDateFull } from '@/lib/format';

/** A timestamp in Addis Ababa time, with the full date and time on hover. */
export function DateTime({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-slate-400">—</span>;
  return (
    <time dateTime={value} title={formatDateFull(value)} className="whitespace-nowrap">
      {formatDate(value)}
    </time>
  );
}
