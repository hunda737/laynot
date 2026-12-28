import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { MAX_PICTURE_BYTES, listFlags, uploadPicture } from '@/api/pictures';
import { Button } from '@/components/Button';
import { Select } from '@/components/fields';
import { QuestionPicture } from '@/components/QuestionPicture';
import { friendlyMessage } from '@/lib/errors';

interface Props {
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
  error?: string;
}

/** A question's picture: one of the built-in flags, or an uploaded JPG or PNG. */
export function PictureField({ value, onChange, disabled, error }: Props) {
  const flags = useQuery({ queryKey: ['flags'], queryFn: listFlags, staleTime: Infinity });
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const sorted = [...(flags.data ?? [])].sort((a, b) => a.name.en.localeCompare(b.name.en));
  const isFlag = sorted.some((f) => f.key === value);

  async function upload(chosen: File) {
    setProblem(undefined);
    if (chosen.size > MAX_PICTURE_BYTES) return setProblem('The picture is larger than 2 MB.');
    setBusy(true);
    try {
      onChange(await uploadPicture(chosen));
    } catch (e) {
      setProblem(friendlyMessage(e));
    } finally {
      setBusy(false);
    }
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
            <Button size="sm" loading={busy} disabled={disabled} onClick={() => file.current?.click()}>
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
              if (chosen) void upload(chosen);
            }}
          />
          <p className="text-xs text-slate-500">
            JPG or PNG, up to 2 MB. Players see it above the question. It must not show the answer in writing. Only upload pictures you are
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
