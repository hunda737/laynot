import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

const CONTROL =
  'block w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 ' +
  'read-only:bg-slate-50 read-only:text-slate-600 disabled:bg-slate-100 disabled:text-slate-500';

function border(error?: string) {
  return error ? 'border-red-500' : 'border-slate-300';
}

interface FieldChrome {
  label: string;
  error?: string;
  hint?: ReactNode;
  /** Visually hide the label (it stays for screen readers). */
  hideLabel?: boolean;
}

function Chrome({ id, label, error, hint, hideLabel, children }: FieldChrome & { id: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'mb-1 block text-sm font-medium text-slate-700'}>
        {label}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({ label, error, hint, hideLabel, className = '', ...rest }: InputHTMLAttributes<HTMLInputElement> & FieldChrome) {
  const id = useId();
  return (
    <Chrome id={id} label={label} error={error} hint={hint} hideLabel={hideLabel}>
      <input id={id} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${CONTROL} ${border(error)} ${className}`} {...rest} />
    </Chrome>
  );
}

export function Textarea({ label, error, hint, hideLabel, className = '', rows = 3, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldChrome) {
  const id = useId();
  return (
    <Chrome id={id} label={label} error={error} hint={hint} hideLabel={hideLabel}>
      <textarea id={id} rows={rows} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${CONTROL} ${border(error)} ${className}`} {...rest} />
    </Chrome>
  );
}

export function Select({ label, error, hint, hideLabel, className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & FieldChrome) {
  const id = useId();
  return (
    <Chrome id={id} label={label} error={error} hint={hint} hideLabel={hideLabel}>
      <select id={id} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined} className={`${CONTROL} ${border(error)} ${className}`} {...rest}>
        {children}
      </select>
    </Chrome>
  );
}
