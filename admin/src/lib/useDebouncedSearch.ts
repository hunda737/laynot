import { useEffect, useEffectEvent, useState } from 'react';

/**
 * A search box whose text is its own state, written to the URL after a pause.
 * When the URL changes from outside (back button, a "clear filters" button) the text follows it,
 * but not when the change is the one this box just made, so typing never gets overwritten.
 */
export function useDebouncedSearch(urlValue: string, commit: (value: string) => void, delay = 300) {
  const [text, setText] = useState(urlValue);
  const [seen, setSeen] = useState(urlValue);
  const [lastCommit, setLastCommit] = useState(urlValue);

  // Adjusting state during render is React's recommended way to follow a changing prop.
  if (urlValue !== seen) {
    setSeen(urlValue);
    if (urlValue !== lastCommit) setText(urlValue);
  }

  const send = useEffectEvent((value: string) => {
    setLastCommit(value);
    commit(value);
  });

  useEffect(() => {
    const trimmed = text.trim();
    if (trimmed === urlValue) return;
    const t = setTimeout(() => send(trimmed), delay);
    return () => clearTimeout(t);
  }, [text, urlValue, delay]);

  return [text, setText] as const;
}
