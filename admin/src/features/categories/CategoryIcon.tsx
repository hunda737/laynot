import { ICON_PATHS } from './icons';
import { COLORS } from './look';

/** An icon in the current text colour. One this portal doesn't know shows nothing. */
export function Glyph({ name, className = 'size-5' }: { name: string; className?: string }) {
  const d = Object.hasOwn(ICON_PATHS, name) ? ICON_PATHS[name as keyof typeof ICON_PATHS] : '';
  return (
    <svg viewBox="0 0 512 512" fill="currentColor" aria-hidden className={className}>
      <path d={d} />
    </svg>
  );
}

/** A category's icon on its colour, as players see it. */
export function CategoryIcon({ icon, color, className = 'size-9' }: { icon: string; color: string; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-lg text-white ${className}`} style={{ backgroundColor: COLORS[color] ?? COLORS.slate }}>
      <Glyph name={icon} />
    </span>
  );
}
