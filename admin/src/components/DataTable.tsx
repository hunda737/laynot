import type { ReactNode } from 'react';
import { CARDS } from './cards';
import { Skeleton } from './feedback';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  /** What to call the value on a phone, where rows are cards. Defaults to a plain-text `header`; '' gives buttons the whole width. */
  label?: string;
  /** Keeps the header in view on a phone with this text beside it, for one that does something (select all). */
  phoneHeader?: string;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string | number;
  loading?: boolean;
  /** Shown instead of the rows when there are none. */
  empty?: ReactNode;
  rowClassName?: (row: T) => string;
  caption?: string;
}

const SKELETON_ROWS = 6;

const labelOf = <T,>(c: Column<T>) => (c.label ?? (typeof c.header === 'string' ? c.header : '')) || undefined;

export function DataTable<T>({ columns, rows, rowKey, loading, empty, rowClassName, caption }: DataTableProps<T>) {
  const showEmpty = !loading && rows && rows.length === 0;
  return (
    <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table role="table" className={`min-w-full divide-y divide-slate-200 text-sm ${CARDS.table}`}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead role="rowgroup" className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 max-md:block">
          <tr role="row" className="max-md:block">
            {columns.map((c) => (
              <th
                key={c.key}
                role="columnheader"
                scope="col"
                className={`px-3 py-2.5 ${c.className ?? ''} ${c.phoneHeader ? 'max-md:flex max-md:w-auto max-md:items-center max-md:gap-3' : CARDS.th}`}
              >
                {c.header}
                {c.phoneHeader && (
                  <span aria-hidden className="md:hidden">
                    {c.phoneHeader}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={`divide-y divide-slate-100 ${CARDS.body}`}>
          {loading &&
            Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <tr key={i} role="row" data-testid="skeleton-row" className={CARDS.row}>
                {columns.map((c) => (
                  <td key={c.key} role="cell" className="px-3 py-3 max-md:block max-md:px-0 max-md:py-1.5">
                    <Skeleton className="h-4 w-full max-w-[12rem]" />
                  </td>
                ))}
              </tr>
            ))}
          {!loading &&
            rows?.map((row) => (
              <tr key={rowKey(row)} role="row" className={`${rowClassName?.(row) ?? 'hover:bg-slate-50'} ${CARDS.row}`}>
                {columns.map((c) => (
                  <td key={c.key} role="cell" data-label={labelOf(c)} className={`px-3 py-2.5 align-top ${c.className ?? ''} ${CARDS.cell} max-md:has-[>div:empty]:hidden`}>
                    <div className={CARDS.value}>{c.cell(row)}</div>
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
      {showEmpty && empty}
    </div>
  );
}
