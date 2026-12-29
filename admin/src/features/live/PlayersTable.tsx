import { useState } from 'react';
import type { ReactNode } from 'react';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { EmptyState } from '@/components/feedback';
import { Input } from '@/components/fields';
import { personLabel } from '@/lib/format';

/** A longer list than this can't be seen at a glance, so it gets a search box. A room holds up to 200. */
const SEARCH_FROM = 20;

interface Row {
  userId: number;
  name: string | null;
}

/** The players of one room or one game. */
export function PlayersTable<T extends Row>({ columns, players, empty }: { columns: Column<T>[]; players: T[]; empty?: ReactNode }) {
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();
  const searchable = players.length > SEARCH_FROM;
  const rows = searchable && wanted ? players.filter((p) => personLabel(p.name, p.userId).toLowerCase().includes(wanted)) : players;

  return (
    <>
      {searchable && (
        <div className="mb-2 max-w-xs">
          <Input label="Find a player" hideLabel type="search" placeholder={`Find one of ${players.length} players`} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      )}
      <DataTable caption="Players" columns={columns} rows={rows} rowKey={(p) => p.userId} empty={players.length > 0 ? <EmptyState title="No player with that name" /> : empty} />
    </>
  );
}
