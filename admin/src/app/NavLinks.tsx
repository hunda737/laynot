import { useId } from 'react';
import { NavLink } from 'react-router';
import type { Role } from '@/api/types';
import { navFor } from './nav';

/** The portal's pages for a role, used by the sidebar and the phone drawer. */
export function NavLinks({ role, onPick }: { role: Role; onPick?: () => void }) {
  const id = useId();
  return (
    <nav aria-label="Main" className="space-y-4 px-2 pb-4">
      {navFor(role).map((g, i) => (
        <div key={g.title ?? i}>
          {g.title && (
            <h2 id={`${id}-${i}`} className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
              {g.title}
            </h2>
          )}
          <ul aria-labelledby={g.title ? `${id}-${i}` : undefined} className="space-y-0.5">
            {g.items.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  onClick={onPick}
                  className={({ isActive }) =>
                    `block rounded-md px-3 py-1.5 text-sm font-medium max-lg:flex max-lg:min-h-11 max-lg:items-center ${isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'}`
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
  );
}
