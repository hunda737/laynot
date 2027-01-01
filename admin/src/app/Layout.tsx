import { useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useCurrentUser, useAuth } from '@/auth/AuthProvider';
import { PasswordDialog } from '@/auth/PasswordDialog';
import { Button } from '@/components/Button';
import { RoleBadge } from '@/components/Badge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { AccountMenu } from './AccountMenu';
import { NavDrawer } from './NavDrawer';
import { NavLinks } from './NavLinks';

export function Layout() {
  const user = useCurrentUser();
  const { signOut } = useAuth();
  const [password, setPassword] = useState(false);
  // The drawer belongs to the page it was opened on, so the browser's Back button closes it too.
  const { key } = useLocation();
  const [drawerOn, setDrawerOn] = useState<string | null>(null);
  const name = user.displayName || user.username || user.phone || `User #${user.id}`;

  return (
    // From lg up the page area scrolls by itself. Below it the whole document does, under a sticky header.
    <div className="flex min-h-full lg:h-full lg:min-h-screen">
      <aside className="hidden w-52 shrink-0 border-r border-slate-200 bg-white lg:block">
        <div className="px-4 py-4 text-lg font-semibold text-indigo-700">Laynot Admin</div>
        <NavLinks role={user.role} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-1 border-b border-slate-200 bg-white px-2 py-1 lg:hidden">
          <button
            type="button"
            aria-label="Open menu"
            aria-haspopup="dialog"
            aria-expanded={drawerOn === key}
            onClick={() => setDrawerOn(key)}
            className="inline-flex size-11 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100"
          >
            <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <span className="flex-1 truncate text-lg font-semibold text-indigo-700">Laynot Admin</span>
          <AccountMenu user={user} name={name} onPassword={() => setPassword(true)} onSignOut={() => void signOut()} />
        </header>
        <header className="hidden items-center justify-end gap-3 border-b border-slate-200 bg-white px-6 py-2.5 lg:flex">
          <span className="text-sm text-slate-700">{name}</span>
          <RoleBadge role={user.role} />
          <ThemeToggle />
          <Button size="sm" onClick={() => setPassword(true)}>
            {user.username ? 'Change password' : 'Set a password'}
          </Button>
          <Button size="sm" onClick={() => void signOut()}>
            Sign out
          </Button>
        </header>
        <main className="min-w-0 flex-1 p-4 lg:overflow-x-auto lg:p-6">
          <Outlet />
        </main>
      </div>
      {drawerOn === key && <NavDrawer role={user.role} onClose={() => setDrawerOn(null)} />}
      {password && <PasswordDialog onClose={() => setPassword(false)} />}
    </div>
  );
}
