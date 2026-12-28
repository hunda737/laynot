import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { useCurrentUser, useAuth } from '@/auth/AuthProvider';
import { PasswordDialog } from '@/auth/PasswordDialog';
import { Button } from '@/components/Button';
import { RoleBadge } from '@/components/Badge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { navFor } from './nav';

export function Layout() {
  const user = useCurrentUser();
  const { signOut } = useAuth();
  const [password, setPassword] = useState(false);

  return (
    <div className="flex h-full min-h-screen">
      <aside className="w-52 shrink-0 border-r border-slate-200 bg-white">
        <div className="px-4 py-4 text-lg font-semibold text-indigo-700">Laynot Admin</div>
        <nav aria-label="Main" className="space-y-4 px-2 pb-4">
          {navFor(user.role).map((g, i) => (
            <div key={g.title ?? i}>
              {g.title && (
                <h2 id={`nav-${i}`} className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {g.title}
                </h2>
              )}
              <ul aria-labelledby={g.title ? `nav-${i}` : undefined} className="space-y-0.5">
                {g.items.map((n) => (
                  <li key={n.to}>
                    <NavLink
                      to={n.to}
                      className={({ isActive }) =>
                        `block rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'}`
                      }
                    >
                      {n.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-end gap-3 border-b border-slate-200 bg-white px-6 py-2.5">
          <span className="text-sm text-slate-700">{user.displayName || user.username || user.phone || `User #${user.id}`}</span>
          <RoleBadge role={user.role} />
          <ThemeToggle />
          <Button size="sm" onClick={() => setPassword(true)}>
            {user.username ? 'Change password' : 'Set a password'}
          </Button>
          <Button size="sm" onClick={() => void signOut()}>
            Sign out
          </Button>
        </header>
        <main className="min-w-0 flex-1 overflow-x-auto p-6">
          <Outlet />
        </main>
      </div>
      {password && <PasswordDialog onClose={() => setPassword(false)} />}
    </div>
  );
}
