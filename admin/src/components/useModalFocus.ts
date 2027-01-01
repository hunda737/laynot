import { useEffect, useEffectEvent } from 'react';
import type { RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface Options {
  open: boolean;
  onClose: () => void;
  /** When false, Esc does nothing. */
  dismissible?: boolean;
}

/** While open: keeps focus inside `ref`, closes with Esc, and afterwards returns focus to what opened it. */
export function useModalFocus(ref: RefObject<HTMLElement | null>, { open, onClose, dismissible = true }: Options) {
  // Reads the latest props from the key handler without re-running the focus setup on every render.
  const requestClose = useEffectEvent(() => {
    if (dismissible) onClose();
  });
  const canDismiss = useEffectEvent(() => dismissible);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (!el) return;
    // Prefer a field in the body over the close button.
    const first = el.querySelector<HTMLElement>('[data-autofocus], textarea, input, select') ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el;
    first.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (canDismiss()) {
          e.stopPropagation();
          requestClose();
        }
        return;
      }
      if (e.key !== 'Tab' || !el) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === firstItem || document.activeElement === el)) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        firstItem.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [open, ref]);
}
