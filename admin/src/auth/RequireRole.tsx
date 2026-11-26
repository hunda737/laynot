import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from './AuthProvider';

export function Splash() {
  return (
    <div role="status" className="flex h-full items-center justify-center text-sm text-slate-500">
      Restoring your session…
    </div>
  );
}

function NoAccess() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-lg font-semibold text-slate-900">You don't have access to this page</h1>
      <p className="mt-2 text-sm text-slate-600">Only admins can manage users. Ask an admin if you need it.</p>
    </div>
  );
}

/** Guards a route. "editor" lets editors and admins in; "admin" lets admins in. */
export function RequireRole({ role, children }: { role: 'editor' | 'admin'; children: ReactNode }) {
  const { status, user, signedOut } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <Splash />;
  if (status === 'anonymous' || !user) {
    // Keep the page the user was on so sign-in can return to it.
    const to = signedOut ? '/login' : `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    return <Navigate to={to} replace />;
  }
  if (role === 'admin' && user.role !== 'admin') return <NoAccess />;
  return children;
}
