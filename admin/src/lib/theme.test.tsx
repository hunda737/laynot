import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeToggle } from '@/components/ThemeToggle';
import { THEME_KEY, applyTheme, currentTheme, setTheme } from './theme';

function systemPrefers(dark: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: dark && query.includes('dark'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});

describe('theme', () => {
  it('follows the system until a choice is saved', () => {
    systemPrefers(true);
    expect(currentTheme()).toBe('dark');
    systemPrefers(false);
    expect(currentTheme()).toBe('light');
  });

  it('prefers the saved choice over the system', () => {
    systemPrefers(true);
    localStorage.setItem(THEME_KEY, 'light');
    expect(currentTheme()).toBe('light');
  });

  it('ignores a corrupt saved value', () => {
    systemPrefers(false);
    localStorage.setItem(THEME_KEY, 'purple');
    expect(currentTheme()).toBe('light');
  });

  it('applies the theme to the page', () => {
    applyTheme('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    applyTheme('light');
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('saves what setTheme is given', () => {
    act(() => setTheme('dark'));
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');
  });
});

describe('ThemeToggle', () => {
  it('switches modes, and the switch survives a reload', async () => {
    systemPrefers(false);
    render(<ThemeToggle />);
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');

    await userEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('starts dark when the system is dark', () => {
    systemPrefers(true);
    render(<ThemeToggle />);
    expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeInTheDocument();
  });
});
