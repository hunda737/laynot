import { useEffect, useRef, useState } from 'react';
import type { User } from '@/api/types';
import { RoleBadge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { ThemeToggle } from '@/components/ThemeToggle';

interface AccountMenuProps {
  user: User;
  name: string;
  onPassword: () => void;
  onSignOut: () => void;
}

/** What the wide header shows in a row, folded behind one button on phones. */
export function AccountMenu({ user, name, onPassword, onSignOut }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    }
    function onPointer(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        aria-label="Account"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex size-11 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100"
      >
        <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 8 0 0 1 16 0" />
        </svg>
      </button>
      {open && (
        <div role="group" aria-label="Account" className="absolute right-0 top-full mt-1 w-64 space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-xl">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-slate-900 wrap-anywhere">{name}</p>
              <RoleBadge role={user.role} />
            </div>
            <ThemeToggle />
          </div>
          <Button
            className="w-full"
            onClick={() => {
              setOpen(false);
              // This menu is about to go, so the dialog needs something that stays to return focus to.
              button.current?.focus();
              onPassword();
            }}
          >
            {user.username ? 'Change password' : 'Set a password'}
          </Button>
          <Button className="w-full" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}
