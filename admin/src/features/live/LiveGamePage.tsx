import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { getRoomGame } from '@/api/rooms';
import type { Category, RoomGame, RoomGamePlayer, RoomGameQuestion } from '@/api/types';
import { Badge } from '@/components/Badge';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/feedback';
import { isApiError, notServedYet } from '@/lib/errors';
import { personLabel } from '@/lib/format';
import { GAME_END } from './labels';
import { PlayersTable } from './PlayersTable';
import { topicName, useCategories } from '@/features/questions/queries';

const playerColumns: Column<RoomGamePlayer>[] = [
  { key: 'rank', header: 'Rank', cell: (p) => p.rank ?? '–', className: 'tabular-nums' },
  {
    key: 'player',
    header: 'Player',
    cell: (p) => (
      <span className="flex items-center gap-2 max-md:flex-wrap">
        {personLabel(p.name, p.userId)}
        {p.host && <Badge tone="indigo">Host</Badge>}
        {p.left && <Badge tone="amber">Left</Badge>}
      </span>
    ),
  },
  { key: 'score', header: 'Score', cell: (p) => p.score, className: 'tabular-nums' },
  { key: 'correct', header: 'Right answers', cell: (p) => p.correct, className: 'tabular-nums' },
  { key: 'coins', header: 'Coins', cell: (p) => p.coins, className: 'tabular-nums' },
];

const questionColumns: Column<RoomGameQuestion>[] = [
  { key: 'number', header: '#', cell: (q) => q.index + 1, className: 'tabular-nums' },
  { key: 'text', header: 'Question', cell: (q) => q.text.en },
  { key: 'right', header: 'Right', cell: (q) => q.right, className: 'tabular-nums' },
  { key: 'wrong', header: 'Wrong', cell: (q) => q.wrong, className: 'tabular-nums' },
  { key: 'none', header: 'No answer', cell: (q) => q.noAnswer, className: 'tabular-nums' },
];

function topicLabel(g: RoomGame, categories: Category[] | undefined): string {
  if (g.poolIds.length > 0) return g.poolIds.map((id, i) => g.poolNames[i] || `Pool #${id}`).join(', ');
  return g.category ? topicName(categories, g.category) : 'No topic chosen';
}

export function LiveGamePage() {
  const { id = '' } = useParams<{ id: string }>();
  const categories = useCategories();
  const query = useQuery({ queryKey: ['room-game', id], queryFn: () => getRoomGame(id), enabled: id !== '' });

  const back = (
    <p className="mb-2 text-sm">
      <Link to="/live/history" className="text-indigo-700 hover:underline">
        ‹ All past games
      </Link>
    </p>
  );

  if (!query.data) {
    return (
      <div>
        {back}
        <PageHeader title="Past game" />
        {query.isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : isApiError(query.error, 'game_not_found') ? (
          <EmptyState title="No record of this game">Only games that started are kept. One that has just ended can take a few seconds to appear.</EmptyState>
        ) : (
          <ErrorBanner error={notServedYet(query.error, 'Live room history')} onRetry={() => void query.refetch()} title="Couldn't load this game" />
        )}
      </div>
    );
  }

  const { game, players, questions } = query.data;
  const facts = [
    { label: 'Started', value: <DateTime value={game.startedAt} /> },
    { label: 'Ended', value: <DateTime value={game.endedAt} /> },
    { label: 'Topic', value: topicLabel(game, categories.data) },
    { label: 'Questions asked', value: `${questions.length} of ${game.questions}` },
    { label: 'Players', value: `${game.players} of ${game.maxPlayers} places` },
  ];

  return (
    <div className="mx-auto max-w-4xl">
      {back}
      <PageHeader title={`Game in room ${game.code}`} subtitle={<>Hosted by {personLabel(game.hostName, game.hostId)}</>}>
        <Badge tone={GAME_END[game.ended].tone}>{GAME_END[game.ended].label}</Badge>
      </PageHeader>

      <dl className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-3 rounded-lg border border-slate-200 bg-white p-4 text-sm">
        {facts.map((f) => (
          <div key={f.label}>
            <dt className="text-xs text-slate-500">{f.label}</dt>
            <dd className="font-medium text-slate-900">{f.value}</dd>
          </div>
        ))}
      </dl>

      <h2 className="mb-2 text-sm font-semibold text-slate-900">Players</h2>
      <PlayersTable columns={playerColumns} players={players} />
      {game.ended !== 'finished' && <p className="mt-2 text-xs text-slate-500">The game didn't finish, so nobody got coins for it.</p>}

      <h2 className="mb-2 mt-6 text-sm font-semibold text-slate-900">Questions</h2>
      <DataTable caption="Questions" columns={questionColumns} rows={questions} rowKey={(q) => q.index} />
    </div>
  );
}
