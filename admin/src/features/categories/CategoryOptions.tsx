import type { Category } from '@/api/types';

/** The categories as options of a <select>. Hidden ones stay: staff fill a category before players see it. */
export function CategoryOptions({ categories }: { categories: Category[] | undefined }) {
  return categories?.map((c) => (
    <option key={c.id} value={c.id}>
      {c.name.en}
      {c.hidden ? ' (hidden)' : ''}
    </option>
  ));
}
