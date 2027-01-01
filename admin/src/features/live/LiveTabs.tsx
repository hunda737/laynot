import { NavLink } from 'react-router';

const TABS = [
  { to: '/live', label: 'Open now' },
  { to: '/live/history', label: 'History' },
];

export function LiveTabs() {
  return (
    <nav aria-label="Live rooms views" className="mb-4 flex gap-1 border-b border-slate-200">
      {TABS.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end
          className={({ isActive }) =>
            `-mb-px border-b-2 px-3 py-2 text-sm font-medium max-lg:flex max-lg:min-h-11 max-lg:items-center ${isActive ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`
          }
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
