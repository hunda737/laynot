import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { listUsers, updateUser } from '@/api/users';
import type { Role, User, UserList } from '@/api/types';
import { useCurrentUser } from '@/auth/AuthProvider';
import { RoleBadge, UserStatusBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { DataTable } from '@/components/DataTable';
import type { Column } from '@/components/DataTable';
import { DateTime } from '@/components/DateTime';
import { ConfirmDialog } from '@/components/Dialog';
import { EmptyState, ErrorBanner, PageHeader } from '@/components/feedback';
import { Input, Select } from '@/components/fields';
import { Pagination } from '@/components/Pagination';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { useDebouncedSearch } from '@/lib/useDebouncedSearch';

type Pending = { user: User; role: Role } | { user: User; status: 'active' | 'banned' };

const ROLES: Role[] = ['player', 'editor', 'admin'];

function who(u: User): string {
  return `${u.displayName || u.phone || 'Unnamed'} (User #${u.id})`;
}

export function UsersPage() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const pageNum = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1;
  const [pending, setPending] = useState<Pending | null>(null);

  function update(changes: Record<string, string | number | null>) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '' || (k === 'page' && v === 1)) next.delete(k);
          else next.set(k, String(v));
        }
        if (!('page' in changes)) next.delete('page');
        return next;
      },
      { replace: true },
    );
  }

  const [search, setSearch] = useDebouncedSearch(q, (value) => update({ q: value }));

  const list = useQuery({ queryKey: ['users', { q, page }], queryFn: () => listUsers({ q: q || undefined, page }), placeholderData: (prev) => prev });

  const change = useMutation({
    mutationFn: ({ user, ...patch }: Pending) => updateUser(user.id, patch),
    onSuccess: (saved) => {
      // Swap the saved user into every cached page so the row updates without a refetch.
      qc.setQueriesData<UserList>({ queryKey: ['users'] }, (old) => old && { ...old, users: old.users.map((u) => (u.id === saved.id ? saved : u)) });
      toast.success(`${who(saved)} updated`);
      setPending(null);
    },
    onError: (err) => {
      toast.error(friendlyMessage(err));
      setPending(null);
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });

  const columns: Column<User>[] = [
    { key: 'id', header: 'ID', cell: (u) => <span className="font-mono">{u.id}</span> },
    { key: 'name', header: 'Name', cell: (u) => u.displayName || <span className="text-slate-400">—</span> },
    { key: 'phone', header: 'Phone', cell: (u) => u.phone ?? <span className="text-slate-400">—</span> },
    { key: 'tg', header: 'Telegram', cell: (u) => (u.telegram ? (u.telegram.username ? `@${u.telegram.username}` : `#${u.telegram.id}`) : <span className="text-slate-400">—</span>) },
    {
      key: 'role',
      header: 'Role',
      cell: (u) => {
        const self = u.id === me.id;
        return (
          <div className="flex items-center gap-2">
            <RoleBadge role={u.role} />
            <Select
              label={`Role for ${who(u)}`}
              hideLabel
              value={u.role}
              disabled={self || change.isPending}
              title={self ? "You can't change your own role" : undefined}
              onChange={(e) => setPending({ user: u, role: e.target.value as Role })}
              className="!w-auto py-1"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          </div>
        );
      },
    },
    { key: 'status', header: 'Status', cell: (u) => <UserStatusBadge status={u.status} /> },
    { key: 'joined', header: 'Joined', cell: (u) => <DateTime value={u.createdAt} /> },
    { key: 'seen', header: 'Last seen', cell: (u) => <DateTime value={u.lastSeenAt} /> },
    {
      key: 'actions',
      header: '',
      cell: (u) => {
        const self = u.id === me.id;
        const banned = u.status === 'banned';
        return (
          <Button
            size="sm"
            variant={banned ? 'secondary' : 'danger'}
            disabled={self || change.isPending}
            title={self ? "You can't change your own status" : undefined}
            onClick={() => setPending({ user: u, status: banned ? 'active' : 'banned' })}
          >
            {banned ? 'Unban' : 'Ban'}
          </Button>
        );
      },
    },
  ];

  const dialog = (() => {
    if (!pending) return null;
    const name = who(pending.user);
    if ('role' in pending) {
      const demote = ROLES.indexOf(pending.role) < ROLES.indexOf(pending.user.role);
      return { title: 'Change role?', message: `Change ${name} from ${pending.user.role} to ${pending.role}?`, label: 'Change role', danger: demote };
    }
    return pending.status === 'banned'
      ? { title: 'Ban this user?', message: `Ban ${name}? Their sessions end immediately and they can't sign in.`, label: 'Ban user', danger: true }
      : { title: 'Unban this user?', message: `Let ${name} sign in again?`, label: 'Unban user', danger: false };
  })();

  return (
    <div>
      <PageHeader title="Users" subtitle="Change roles and ban accounts. Admins only." />
      <div className="mb-4 max-w-sm">
        <Input label="Search" type="search" placeholder="Name, phone, user ID or Telegram" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {list.isError && !list.data ? (
        <ErrorBanner error={list.error} onRetry={() => void list.refetch()} title="Couldn't load users" />
      ) : (
        <>
          <DataTable
            caption="Users"
            columns={columns}
            rows={list.data?.users}
            rowKey={(u) => u.id}
            loading={list.isPending}
            empty={<EmptyState title="No users found">{q ? 'Try a different search.' : 'Nobody has signed up yet.'}</EmptyState>}
          />
          {list.data && <Pagination page={page} count={list.data.users.length} onPage={(p) => update({ page: p })} />}
        </>
      )}

      <ConfirmDialog
        open={!!pending && !!dialog}
        title={dialog?.title ?? ''}
        message={dialog?.message}
        confirmLabel={dialog?.label ?? 'Confirm'}
        danger={dialog?.danger}
        loading={change.isPending}
        onConfirm={() => pending && change.mutate(pending)}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
