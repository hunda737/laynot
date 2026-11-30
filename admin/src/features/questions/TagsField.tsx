import { useState } from 'react';
import { Input } from '@/components/fields';

const parse = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

const same = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

interface TagsFieldProps {
  value: string[];
  onChange: (tags: string[]) => void;
  error?: string;
  disabled?: boolean;
}

/**
 * Tags typed as a comma-separated list. The first one is the subtopic: the game never serves two
 * questions on the same subtopic back to back. The text is kept as typed, so a trailing comma
 * doesn't vanish while the editor is still writing; the form only ever holds the parsed list.
 */
export function TagsField({ value, onChange, error, disabled }: TagsFieldProps) {
  const [text, setText] = useState(value.join(', '));
  const [seen, setSeen] = useState(value);

  // When the form is reset from outside (reloading someone else's version), show the new tags. Typing
  // also changes `value`, but then the text already parses to it and is left as typed.
  if (value !== seen) {
    setSeen(value);
    if (!same(parse(text), value)) setText(value.join(', '));
  }

  return (
    <Input
      label="Tags"
      hint="Comma-separated. The first is the subtopic, so two questions on it never come back to back."
      placeholder="rivers, ethiopia"
      value={text}
      disabled={disabled}
      error={error}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
    />
  );
}
