import type { ReactNode } from 'react';
import { Skeleton } from './feedback';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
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

export function DataTable<T>({ columns, rows, rowKey, loading, empty, rowClassName, caption }: DataTableProps<T>) {
  const showEmpty = !loading && rows && rows.length === 0;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`px-3 py-2.5 ${c.className ?? ''}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {loading &&
            Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <tr key={i} data-testid="skeleton-row">
                {columns.map((c) => (
                  <td key={c.key} className="px-3 py-3">
                    <Skeleton className="h-4 w-full max-w-[12rem]" />
                  </td>
                ))}
              </tr>
            ))}
          {!loading &&
            rows?.map((row) => (
              <tr key={rowKey(row)} className={rowClassName?.(row) ?? 'hover:bg-slate-50'}>
                {columns.map((c) => (
                  <td key={c.key} className={`px-3 py-2.5 align-top ${c.className ?? ''}`}>
                    {c.cell(row)}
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
