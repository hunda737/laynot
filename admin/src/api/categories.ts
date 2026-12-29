import { request } from './client';
import type { Category, Localized } from './types';

/** Every category, hidden ones too, in the order players see them. */
export const listCategories = () => request<{ categories: Category[] }>('GET', '/v1/admin/categories').then((r) => r.categories);

export interface CategoryInput {
  name: Localized;
  icon: string;
  color: string;
}

/** A new category starts hidden, at the end of the list. */
export const createCategory = (body: CategoryInput) => request<Category>('POST', '/v1/admin/categories', { body });

export const updateCategory = (id: string, body: Partial<CategoryInput & { hidden: boolean }>) =>
  request<Category>('PATCH', `/v1/admin/categories/${encodeURIComponent(id)}`, { body });

/** `ids` must be every category, or the server says the list has changed. */
export const orderCategories = (ids: string[]) =>
  request<{ categories: Category[] }>('PUT', '/v1/admin/categories/order', { body: { ids } }).then((r) => r.categories);

/** Only for a category that was never used. */
export const deleteCategory = (id: string) => request<undefined>('DELETE', `/v1/admin/categories/${encodeURIComponent(id)}`);
