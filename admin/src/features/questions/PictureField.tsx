import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { MAX_PICTURE_BYTES, addPictureLink, listFlags, uploadPicture } from '@/api/pictures';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/fields';
import { QuestionPicture } from '@/components/QuestionPicture';
import { friendlyMessage } from '@/lib/errors';

interface Props {
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
  error?: string;
}

/** A question's picture: one of the built-in flags, or a JPG or PNG from this computer or a web link. */
export function PictureField({ value, onChange, disabled, error }: Props) {
  const flags = useQuery({ queryKey: ['flags'], queryFn: listFlags, staleTime: Infinity });
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'file' | 'link' | null>(null);
  const [link, setLink] = useState('');
  const [problem, setProblem] = useState<string>();
  const sorted = [...(flags.data ?? [])].sort((a, b) => a.name.en.localeCompare(b.name.en));
  const isFlag = sorted.some((f) => f.key === value);

  async function add(from: 'file' | 'link', save: () => Promise<string>) {
    setProblem(undefined);
    setBusy(from);
    try {
      onChange(await save());
      setLink('');
    } catch (e) {
      setProblem(friendlyMessage(e));
    } finally {
      setBusy(null);
    }
  }

  function upload(chosen: File) {
    if (chosen.size > MAX_PICTURE_BYTES) return setProblem('The picture is larger than 2 MB.');
    void add('file', () => uploadPicture(chosen));
  }

  function addLink() {
    const url = link.trim();
    if (!url || busy || disabled) return;
    if (!/^https?:\/\//i.test(url)) return setProblem('Paste the full address of the picture, starting with https://');
    void add('link', () => addPictureLink(url));
  }

  return (
    <fieldset className="rounded-lg border border-slate-200 p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">Picture</legend>
      <div className="flex flex-wrap items-start gap-4">
        <QuestionPicture picture={value} size="large" />
        <div className="min-w-60 flex-1 space-y-2">
          <Select label="Built-in flag" disabled={disabled} value={isFlag ? value : ''} onChange={(e) => onChange(e.target.value)}>
            <option value="">{value && !isFlag ? 'Uploaded picture' : 'No picture'}</option>
            {sorted.map((f) => (
              <option key={f.key} value={f.key}>
                {f.name.en}
              </option>
            ))}
          </Select>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={busy === 'file'} disabled={disabled || busy !== null} onClick={() => file.current?.click()}>
              Upload a picture
            </Button>
            {value && (
              <Button size="sm" disabled={disabled} onClick={() => onChange('')}>
                Remove picture
              </Button>
            )}
          </div>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg"
            aria-label="Picture file"
            className="hidden"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              e.target.value = '';
              if (chosen) upload(chosen);
            }}
          />
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label="Or paste a picture link"
                type="url"
                inputMode="url"
                placeholder="https://"
                disabled={disabled}
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault(); // Enter would save the question without the picture
                  addLink();
                }}
              />
            </div>
            <Button loading={busy === 'link'} disabled={disabled || busy !== null || !link.trim()} onClick={addLink}>
              Add from link
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            JPG or PNG, up to 2 MB. For a link, right-click the picture and copy the image address; we keep our own copy. Players see it above the question. It must not show the answer in writing. Only upload pictures you are
            allowed to use.
          </p>
          {(problem ?? error) && (
            <p role="alert" className="text-sm text-red-700">
              {problem ?? error}
            </p>
          )}
        </div>
      </div>
    </fieldset>
  );
}
