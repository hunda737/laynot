import type { Role } from '@/api/types';

export interface NavItem {
  to: string;
  label: string;
  /** Hidden from editors. */
  admin?: boolean;
}

export interface NavGroup {
  /** Left out for the dashboard, which stands on its own. */
  title?: string;
  items: NavItem[];
}

const NAV: NavGroup[] = [
  { items: [{ to: '/dashboard', label: 'Dashboard' }] },
  {
    title: 'Questions',
    items: [
      { to: '/questions', label: 'All questions' },
      { to: '/categories', label: 'Categories' },
      { to: '/review', label: 'Review queue' },
      { to: '/reports', label: 'Reports' },
      { to: '/pool', label: 'Pool health' },
    ],
  },
  {
    title: 'Games',
    items: [
      { to: '/daily', label: 'Daily Challenge' },
      { to: '/live', label: 'Live rooms' },
      { to: '/live-pools', label: 'Live question pools' },
      { to: '/duels', label: 'Duels' },
      { to: '/sections', label: 'App sections', admin: true },
    ],
  },
  {
    title: 'Players',
    items: [
      { to: '/users', label: 'Users', admin: true },
      { to: '/leaderboard', label: 'Leaderboard' },
      { to: '/leagues', label: 'Leagues' },
      { to: '/referrals', label: 'Referrals' },
    ],
  },
  {
    title: 'Promotion',
    items: [
      { to: '/prizes', label: 'Prizes' },
      { to: '/sponsors', label: 'Sponsors' },
      { to: '/broadcasts', label: 'Broadcasts', admin: true },
    ],
  },
];

/** The sidebar for a role: pages it can't open are left out. */
export const navFor = (role: Role): NavGroup[] =>
  NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.admin || role === 'admin') })).filter((g) => g.items.length > 0);
