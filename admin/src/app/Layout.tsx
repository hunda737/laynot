import { NavLink, Outlet } from 'react-router';
import { useCurrentUser, useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/Button';
import { RoleBadge } from '@/components/Badge';
import { ThemeToggle } from '@/components/ThemeToggle';

const NAV = [
  { to: '/questions', label: 'Questions', admin: false },
  { to: '/review', label: 'Review queue', admin: false },
  { to: '/reports', label: 'Reports', admin: false },
  { to: '/daily', label: 'Daily Challenge', admin: false },
  { to: '/pool', label: 'Pool health', admin: false },
  { to: '/leaderboard', label: 'Leaderboard', admin: false },
  { to: '/prizes', label: 'Prizes', admin: false },
  { to: '/sponsors', label: 'Sponsors', admin: false },
  { to: '/referrals', label: 'Referrals', admin: false },
  { to: '/leagues', label: 'Leagues', admin: false },
  { to: '/duels', label: 'Duels', admin: false },
  { to: '/live', label: 'Live rooms', admin: false },
  { to: '/live-pools', label: 'Live question pools', admin: false },
  { to: '/broadcasts', label: 'Broadcasts', admin: true },
  { to: '/users', label: 'Users', admin: true },
];

export function Layout() {
  const user = useCurrentUser();
  const { signOut } = useAuth();
  const items = NAV.filter((n) => !n.admin || user.role === 'admin');

  return (
    <div className="flex h-full min-h-screen">
      <aside className="w-52 shrink-0 border-r border-slate-200 bg-white">
        <div className="px-4 py-4 text-lg font-semibold text-indigo-700">Laynot Admin</div>
        <nav aria-label="Main" className="px-2">
          <ul className="space-y-0.5">
            {items.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  className={({ isActive }) =>
                    `block rounded-md px-3 py-2 text-sm font-medium ${isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'}`
                  }
                >
                  {n.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-end gap-3 border-b border-slate-200 bg-white px-6 py-2.5">
          <span className="text-sm text-slate-700">{user.displayName || user.phone || `User #${user.id}`}</span>
          <RoleBadge role={user.role} />
          <ThemeToggle />
          <Button size="sm" onClick={() => void signOut()}>
            Sign out
          </Button>
        </header>
        <main className="min-w-0 flex-1 overflow-x-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
