import { useEffect, useEffectEvent, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Role } from '@/api/types';
import { useModalFocus } from '@/components/useModalFocus';
import { NavLinks } from './NavLinks';

/** The sidebar on phones and small tablets: slides over the page and closes once a page is picked. */
export function NavDrawer({ role, onClose }: { role: Role; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { open: true, onClose });

  // The sidebar takes over at Tailwind's lg, so an open drawer must not stay behind holding focus.
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const wide = window.matchMedia?.('(min-width: 64rem)');
    const onChange = () => {
      if (wide.matches) close();
    };
    wide?.addEventListener('change', onChange);
    return () => wide?.removeEventListener('change', onChange);
  }, []);

  return createPortal(
    <div
      data-testid="drawer-backdrop"
      className="fixed inset-0 z-40 bg-black/50 lg:hidden"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1} className="h-full w-72 max-w-[85%] overflow-y-auto overscroll-contain bg-white shadow-xl">
        <div className="flex items-center justify-between py-2 pl-5 pr-2">
          <span className="text-lg font-semibold text-indigo-700">Laynot Admin</span>
          <button type="button" aria-label="Close menu" onClick={onClose} className="inline-flex size-11 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100">
            ✕
          </button>
        </div>
        <NavLinks role={role} onPick={onClose} />
      </div>
    </div>,
    document.body,
  );
}
