import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

export const THEME_KEY = 'laynot-admin-theme';
const QUERY = '(prefers-color-scheme: dark)';

function stored(): Theme | null {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null; // storage can be blocked
  }
}

function system(): Theme {
  return typeof window !== 'undefined' && window.matchMedia?.(QUERY).matches ? 'dark' : 'light';
}

/** The saved choice, or else what the operating system prefers. */
export function currentTheme(): Theme {
  return stored() ?? system();
}

/** Put the theme on the page: a `dark` class on <html> (see index.css) and the matching native colour scheme. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

const listeners = new Set<() => void>();

/** Save a choice and apply it. */
export function setTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* the choice lasts until the page reloads */
  }
  applyTheme(theme);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Follow the system while nothing is saved.
  const mq = window.matchMedia?.(QUERY);
  const onSystem = () => {
    if (!stored()) {
      applyTheme(system());
      listener();
    }
  };
  mq?.addEventListener?.('change', onSystem);
  return () => {
    listeners.delete(listener);
    mq?.removeEventListener?.('change', onSystem);
  };
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => 'light' as Theme);
  return { theme, toggle: () => setTheme(theme === 'dark' ? 'light' : 'dark') };
}
