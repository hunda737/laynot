import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { getWeeklyBoard } from '@/api/leaderboard';
import type { WeekEntry } from '@/api/types';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { EmptyState, ErrorBanner, Notice, PageHeader } from '@/components/feedback';
import { Input } from '@/components/fields';
import { addDays, isValidDay, mondayOf, todayEAT } from '@/lib/eat';
import { formatDuration, formatNumber, formatWeek } from '@/lib/format';
import { MIN_DAYS_FOR_PRIZE } from '@/features/prizes/labels';
import { WEEKLY_BEST_DAYS } from './constants';

interface WeekNavProps {
  week: string;
  thisWeek: string;
  onWeek: (monday: string) => void;
}

function WeekNav({ week, thisWeek, onWeek }: WeekNavProps) {
  return (
    <div className="mb-4 flex flex-wrap items-end gap-2">
      <Button aria-label="Previous week" onClick={() => onWeek(addDays(week, -7))}>
        ‹
      </Button>
      <div className="w-44">
        <Input
          label="Any day of the week"
          type="date"
          value={week}
          max={addDays(thisWeek, 6)}
          onChange={(e) => isValidDay(e.target.value) && onWeek(mondayOf(e.target.value))}
        />
      </div>
      <Button aria-label="Next week" onClick={() => onWeek(addDays(week, 7))} disabled={week >= thisWeek}>
        ›
      </Button>
      <Button onClick={() => onWeek(thisWeek)} disabled={week === thisWeek}>
        This week
      </Button>
    </div>
  );
}

const COLUMNS: Column<WeekEntry>[] = [
  { key: 'rank', header: 'Rank', className: 'w-16 tabular-nums', cell: (e) => <span className="font-medium text-slate-900">{e.rank}</span> },
  {
    key: 'name',
    header: 'Player',
    cell: (e) => (
      <span className="text-slate-900">
        {e.name}
        {e.me && (
          <span className="ml-2">
            <Badge tone="blue">You</Badge>
          </span>
        )}
      </span>
    ),
  },
  { key: 'score', header: 'Score', className: 'tabular-nums', cell: (e) => <span className="font-medium text-slate-900">{formatNumber(e.score)}</span> },
  { key: 'correct', header: 'Correct', className: 'tabular-nums', cell: (e) => e.correct },
  { key: 'time', header: 'Time', className: 'tabular-nums', cell: (e) => formatDuration(e.totalMs) },
  {
    key: 'days',
    header: 'Days played',
    className: 'tabular-nums',
    cell: (e) => (
      <span title={e.daysPlayed > WEEKLY_BEST_DAYS ? `Only the best ${WEEKLY_BEST_DAYS} days count` : undefined}>
        {e.daysPlayed}
        {e.daysPlayed > WEEKLY_BEST_DAYS && <span className="ml-1.5 text-xs text-slate-500">best {WEEKLY_BEST_DAYS} count</span>}
      </span>
    ),
  },
];

/** Whether the player meets the prize rules. Once the week is over, "no" is final; before that it can still change. */
function eligibleColumn(final: boolean): Column<WeekEntry> {
  const rules = `Needs a display name, "I'm 18 or older" ticked, and ${MIN_DAYS_FOR_PRIZE} finished days in the week.`;
  return {
    key: 'prize',
    header: 'Prize eligible',
    cell: (e) =>
      e.prizeEligible === undefined ? (
        '—'
      ) : e.prizeEligible ? (
        <Badge tone="green" title={rules}>
          Eligible
        </Badge>
      ) : (
        <Badge tone={final ? 'red' : 'amber'} title={rules}>
          {final ? 'Not eligible' : 'Not yet'}
        </Badge>
      ),
  };
}

/** The weekly standings: each player's best five daily scores added together. Read-only. */
export function LeaderboardPage() {
  const [params, setParams] = useSearchParams();
  const thisWeek = mondayOf(todayEAT());
  const requested = params.get('week') ?? '';
  // A week that hasn't started has no board, so it falls back to this one.
  const picked = isValidDay(requested) ? mondayOf(requested) : thisWeek;
  const week = picked > thisWeek ? thisWeek : picked;
  const setWeek = (monday: string) => setParams(monday >= thisWeek ? {} : { week: monday }, { replace: true });

  const board = useQuery({ queryKey: ['leaderboard', 'weekly', week], queryFn: () => getWeeklyBoard(week) });
  const data = board.data;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Leaderboard"
        subtitle={`Each player's best ${WEEKLY_BEST_DAYS} Daily Challenge scores of the week, added together. Ties are split by the time those days took.`}
      />
      <WeekNav week={week} thisWeek={thisWeek} onWeek={setWeek} />

      {board.isError && <ErrorBanner error={board.error} onRetry={() => void board.refetch()} title="Couldn't load the leaderboard" />}

      {!board.isError && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <span className="font-medium text-slate-900">{data ? formatWeek(data.weekStart, data.weekEnd) : formatWeek(week, addDays(week, 6))}</span>
            {data && <Badge tone={data.final ? 'green' : 'amber'}>{data.final ? 'Final' : 'In progress'}</Badge>}
            {data && <span>{data.players === 1 ? '1 player' : `${formatNumber(data.players)} players`}</span>}
          </div>

          <DataTable
            caption="Weekly leaderboard"
            columns={[...COLUMNS, eligibleColumn(!!data?.final)]}
            rows={data?.top}
            loading={board.isPending}
            rowKey={(e) => data?.top.indexOf(e) ?? 0}
            rowClassName={(e) => (e.me ? 'bg-indigo-50' : 'hover:bg-slate-50')}
            empty={<EmptyState title="Nobody has finished a Daily Challenge this week">Players show up here once they finish a day.</EmptyState>}
          />

          {data && (
            <div className="mt-4 space-y-3">
              {data.players > data.top.length && (
                <Notice>
                  Showing the top {data.top.length} of {formatNumber(data.players)} players.
                </Notice>
              )}
              <p className="text-xs text-slate-500">
                Attempts flagged as automated and banned players are left out. Prizes go to the first three eligible players, so someone
                marked not eligible is skipped.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
