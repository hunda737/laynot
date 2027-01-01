import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { createCategory, updateCategory } from '@/api/categories';
import type { Category } from '@/api/types';
import { charCount } from '@/components/BilingualField';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input } from '@/components/fields';
import { friendlyMessage } from '@/lib/errors';
import { CategoryIcon, Glyph } from './CategoryIcon';
import { COLORS, iconLabel, ICONS } from './look';

const MAX_NAME = 40; // the server's limit

interface Props {
  /** The category to change; left out, a new one. */
  category?: Category;
  onClose: () => void;
  onSaved: (saved: Category) => void;
}

/** Name, icon and colour. Mounted only while open, so it always starts from what is saved. */
export function CategoryDialog({ category, onClose, onSaved }: Props) {
  const [en, setEn] = useState(category?.name.en ?? '');
  const [am, setAm] = useState(category?.name.am ?? '');
  const [icon, setIcon] = useState(category?.icon ?? 'star');
  const [color, setColor] = useState(category?.color ?? 'indigo');
  const [tried, setTried] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const body = { name: { en: en.trim(), am: am.trim() }, icon, color };
      return category ? updateCategory(category.id, body) : createCategory(body);
    },
    onSuccess: onSaved,
  });

  const problem = (v: string) => (!v.trim() ? 'Write a name' : charCount(v.trim()) > MAX_NAME ? `Use at most ${MAX_NAME} characters` : undefined);
  const submit = () => {
    setTried(true);
    if (!problem(en) && !problem(am)) save.mutate();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={category ? `Edit ${category.name.en}` : 'Add a category'}
      dismissible={!save.isPending}
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={save.isPending}>
            {category ? 'Save' : 'Add category'}
          </Button>
        </>
      }
    >
      <form
        className="max-h-[65vh] space-y-4 overflow-y-auto px-1 max-md:max-h-none max-md:overflow-visible"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-center gap-3 rounded-lg p-3 text-white" style={{ backgroundColor: COLORS[color] ?? COLORS.slate }}>
          <CategoryIcon icon={icon} color={color} className="size-10 ring-1 ring-white/40" />
          <span className="min-w-0">
            <span className="block truncate font-semibold">{en.trim() || 'English name'}</span>
            <span lang="am" className="block truncate text-sm">
              {am.trim() || 'የአማርኛ ስም'}
            </span>
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label="Name in English" value={en} onChange={(e) => setEn(e.target.value)} error={tried ? problem(en) : undefined} />
          <Input label="Name in Amharic" lang="am" value={am} onChange={(e) => setAm(e.target.value)} error={tried ? problem(am) : undefined} />
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-slate-700">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {Object.entries(COLORS).map(([name, hex]) => (
              <label key={name} title={name} className="cursor-pointer">
                <input type="radio" name="color" value={name} aria-label={name} checked={color === name} onChange={() => setColor(name)} className="peer sr-only" />
                <span
                  className="block size-8 rounded-full ring-offset-2 ring-offset-white peer-checked:ring-2 peer-checked:ring-slate-900 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-indigo-600"
                  style={{ backgroundColor: hex }}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-slate-700">Icon</legend>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1">
            {ICONS.map((name) => (
              <label key={name} title={iconLabel(name)} className="cursor-pointer">
                <input type="radio" name="icon" value={name} aria-label={iconLabel(name)} checked={icon === name} onChange={() => setIcon(name)} className="peer sr-only" />
                <span className="flex size-10 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 peer-checked:bg-indigo-600 peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-indigo-600">
                  <Glyph name={name} />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {!category && <p className="text-xs text-slate-500">It starts hidden, so you can add questions before players see it.</p>}
        {save.isError && (
          <p role="alert" className="text-red-700">
            {friendlyMessage(save.error)}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
