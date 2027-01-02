import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { scriptWarning } from '@/lib/script';

/** Characters as the server counts them (code points), not UTF-16 units. */
export function charCount(s: string | undefined): number {
  return s ? [...s].length : 0;
}

type ControlProps = InputHTMLAttributes<HTMLInputElement> & TextareaHTMLAttributes<HTMLTextAreaElement>;

interface BilingualFieldProps {
  label: ReactNode;
  /** Plain-text name for the inputs' accessible labels, e.g. "Question text". */
  name: string;
  multiline?: boolean;
  rows?: number;
  max?: number;
  enValue: string;
  amValue: string;
  enError?: string;
  amError?: string;
  readOnly?: boolean;
  /** Spread from react-hook-form's register(). */
  enProps: ControlProps;
  amProps: ControlProps;
  /** A marker shown beside the label, e.g. "Correct answer". */
  badge?: ReactNode;
}

function Counter({ value, max, id }: { value: string; max?: number; id: string }) {
  if (!max) return null;
  const n = charCount(value.trim());
  return (
    <span id={id} className={`text-xs tabular-nums ${n > max ? 'font-semibold text-red-600' : 'text-slate-400'}`}>
      {n}/{max}
    </span>
  );
}

/** English and Amharic inputs side by side, with a character counter against the limit. */
export function BilingualField({ label, name, multiline, rows = 3, max, enValue, amValue, enError, amError, readOnly, enProps, amProps, badge }: BilingualFieldProps) {
  const base = useId();
  const cell = (lang: 'en' | 'am', value: string, error: string | undefined, props: ControlProps) => {
    const id = `${base}-${lang}`;
    const warning = readOnly || error ? null : scriptWarning(lang, value);
    const cls = `block w-full rounded-md border px-3 py-2 text-sm placeholder:text-slate-400 read-only:bg-slate-50 read-only:text-slate-600 ${error ? 'border-red-500' : 'border-slate-300'}`;
    const common = {
      id,
      lang,
      readOnly,
      'aria-invalid': !!error || undefined,
      'aria-describedby': [error ? `${id}-error` : '', warning ? `${id}-warning` : '', max ? `${id}-count` : ''].filter(Boolean).join(' ') || undefined,
      className: cls,
      ...props,
    };
    return (
      <div>
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor={id} className="text-xs font-medium text-slate-600">
            {name} <span className="uppercase text-slate-400">({lang === 'en' ? 'English' : 'አማርኛ'})</span>
          </label>
          <Counter value={value} max={max} id={`${id}-count`} />
        </div>
        {multiline ? <textarea rows={rows} {...common} /> : <input type="text" {...common} />}
        {error && (
          <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-600">
            {error}
          </p>
        )}
        {warning && (
          <p id={`${id}-warning`} className="mt-1 text-xs text-amber-700">
            {warning}
          </p>
        )}
      </div>
    );
  };

  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-slate-800">
        {label}
        {badge}
      </legend>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {cell('en', enValue, enError, enProps)}
        {cell('am', amValue, amError, amProps)}
      </div>
    </fieldset>
  );
}
