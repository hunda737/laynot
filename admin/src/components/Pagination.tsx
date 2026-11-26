import { PAGE_SIZE } from '@/api/types';
import { formatNumber } from '@/lib/format';
import { Button } from './Button';

interface PaginationProps {
  page: number;
  onPage: (page: number) => void;
  /** Known only for the questions list. Others rely on a full page meaning "there may be more". */
  total?: number;
  /** Rows on the current page. */
  count: number;
  pageSize?: number;
}

export function Pagination({ page, onPage, total, count, pageSize = PAGE_SIZE }: PaginationProps) {
  const hasNext = total !== undefined ? page * pageSize < total : count >= pageSize;
  if (page === 1 && !hasNext) {
    return total !== undefined && total > 0 ? <p className="mt-3 text-sm text-slate-500">{formatNumber(total)} total</p> : null;
  }
  const from = (page - 1) * pageSize + 1;
  const to = (page - 1) * pageSize + count;
  return (
    <nav aria-label="Pagination" className="mt-3 flex items-center justify-between text-sm text-slate-600">
      <p>{total !== undefined ? `${formatNumber(from)}–${formatNumber(to)} of ${formatNumber(total)}` : `Page ${page}`}</p>
      <div className="flex gap-2">
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button size="sm" disabled={!hasNext} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </nav>
  );
}
