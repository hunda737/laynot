import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Category, Role } from '@/api/types';
import { navFor } from '@/app/nav';
import { makeCategory } from '@/test/fixtures';
import { apiError, json, makeUser, mockFetch, type RecordedCall } from '@/test/helpers';
import { renderElement, renderRoutes } from '@/test/render';
import { LivePoolsPage } from '../livepools/LivePoolsPage';
import { ImportDialog } from '../questions/ImportDialog';
import { topicName } from '../questions/queries';
import { CategoriesPage } from './CategoriesPage';
import { CategoryOptions } from './CategoryOptions';
import { COLORS, ICONS } from './look';

const SPACE = makeCategory({
  id: 'space', sortOrder: 3, icon: 'rocket', color: 'orange', name: { en: 'Space', am: 'ጠፈር' }, hidden: true, servable: 12, playable: false,
  counts: { draft: 0, in_review: 0, published: 0, retired: 0 }, used: false,
});
const BOOKS = makeCategory({ id: 'books', sortOrder: 2, icon: 'book', name: { en: 'Books', am: 'መጻሕፍት' } });

/** A small server that keeps the list, so the page is seen reloading it. */
function setup(role: Role = 'admin', start: Category[] = [makeCategory(), BOOKS, SPACE], refuse?: (c: RecordedCall) => Response | undefined) {
  let list = start;
  const api = mockFetch((call) => {
    const no = refuse?.(call);
    if (no) return no;
    const id = call.path.split('/')[4];
    if (call.method === 'GET') return json(200, { categories: list });
    if (call.method === 'PUT') {
      list = (call.body as { ids: string[] }).ids.map((i) => list.find((c) => c.id === i) as Category);
      return json(200, { categories: list });
    }
    if (call.method === 'DELETE') {
      list = list.filter((c) => c.id !== id);
      return json(204);
    }
    if (call.method === 'POST') {
      const made = { ...SPACE, id: 'new', ...(call.body as object) };
      list = [...list, made];
      return json(201, made);
    }
    list = list.map((c) => (c.id === id ? { ...c, ...(call.body as object) } : c));
    return json(200, list.find((c) => c.id === id));
  });
  renderRoutes({ route: '/categories', user: makeUser({ role }), routes: [{ path: '/categories', element: <CategoriesPage /> }] });
  return { user: userEvent.setup(), sent: () => api.calls.filter((c) => c.method !== 'GET') };
}

const row = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;
const names = () => screen.getAllByRole('row').slice(1).map((r) => /General|Books|Space/.exec(r.textContent ?? '')?.[0]);

describe('categories', () => {
  it('shows editors the list with its counts, and nothing to change it with', async () => {
    setup('editor');
    const general = await row('General');
    expect(within(general).getByText('Shown')).toBeInTheDocument();
    expect(within(general).getByRole('link', { name: '60 Published in General' })).toHaveAttribute('href', '/questions?category=gen&status=published');
    const space = await row('Space');
    expect(within(space).getByText('Hidden')).toBeInTheDocument();
    expect(within(space).getByText('12 of 30 questions needed for Topic Play')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    for (const role of ['editor', 'admin'] as const) expect(navFor(role).flatMap((g) => g.items).map((i) => i.to)).toContain('/categories');
  });

  it('adds one, asking for both names', async () => {
    const { user, sent } = setup();
    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('radio')).toHaveLength(ICONS.length + Object.keys(COLORS).length);
    await user.type(within(dialog).getByLabelText('Name in English'), ' Animals ');
    await user.click(within(dialog).getByRole('radio', { name: 'paw' }));
    await user.click(within(dialog).getByRole('radio', { name: 'green' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    expect(within(dialog).getByText('Write a name')).toBeInTheDocument();
    expect(sent()).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Name in Amharic'), 'እንስሳት');
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent()[0]).toMatchObject({ method: 'POST', path: '/v1/admin/categories', body: { name: { en: 'Animals', am: 'እንስሳት' }, icon: 'paw', color: 'green' } });
  });

  it('renames one, and keeps the dialog open when the server refuses', async () => {
    let taken = true;
    const { user, sent } = setup('admin', undefined, (c) => (c.method === 'PATCH' && taken ? apiError(409, 'name_taken', 'another category has that name') : undefined));
    await user.click(await screen.findByRole('button', { name: 'Edit Books' }));
    const name = screen.getByLabelText('Name in English');
    await user.clear(name);
    await user.type(name, 'Reading');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('another category has that name')).toBeInTheDocument();
    taken = false;
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Reading')).toBeInTheDocument();
    expect(sent().at(-1)).toMatchObject({ path: '/v1/admin/categories/books', body: { name: { en: 'Reading', am: 'መጻሕፍት' }, icon: 'book' } });
  });

  it('moves one, sending the whole order, and keeps the keyboard on it', async () => {
    const { user, sent } = setup();
    expect(await screen.findByRole('button', { name: 'Move General up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Space down' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Space up' }));
    await waitFor(() => expect(names()).toEqual(['General', 'Space', 'Books']));
    expect(sent()[0]).toMatchObject({ method: 'PUT', path: '/v1/admin/categories/order', body: { ids: ['gen', 'space', 'books'] } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move Space up' })).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(names()).toEqual(['Space', 'General', 'Books']));
    // At the top "up" is off, so the other arrow has it.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move Space down' })).toHaveFocus());
  });

  it('asks before hiding, shows at once, and keeps the last one shown', async () => {
    const { user, sent } = setup();
    await user.click(await screen.findByRole('button', { name: 'Hide Books' }));
    expect(sent()).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Hide' }));
    const show = await screen.findByRole('button', { name: 'Show Books' });
    expect(sent()[0]).toMatchObject({ method: 'PATCH', path: '/v1/admin/categories/books', body: { hidden: true } });
    expect(screen.getByRole('button', { name: 'Hide General' })).toBeDisabled();
    await waitFor(() => expect(show).toBeEnabled());
    await user.click(show);
    expect(await screen.findByRole('button', { name: 'Hide Books' })).toBeInTheDocument();
    expect(sent()[1]).toMatchObject({ body: { hidden: false } });
  });

  it('offers to delete only one that was never used', async () => {
    const { user, sent } = setup();
    await user.click(await screen.findByRole('button', { name: 'Delete Space' }));
    expect(screen.queryByRole('button', { name: 'Delete Books' })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(names()).toEqual(['General', 'Books']));
    expect(sent()[0]).toMatchObject({ method: 'DELETE', path: '/v1/admin/categories/space' });
  });

  it('loads the list again when someone else has changed it', async () => {
    const { user } = setup('admin', undefined, (c) => (c.method === 'PUT' ? apiError(409, 'categories_changed', 'the categories have changed; reload and try again') : undefined));
    await user.click(await screen.findByRole('button', { name: 'Move Books up' }));
    expect(await screen.findByText(/the categories have changed/)).toBeInTheDocument();
    expect(names()).toEqual(['General', 'Books', 'Space']);
  });
});

describe('hidden categories elsewhere', () => {
  it('can still be picked for questions, marked as hidden', () => {
    render(<select aria-label="Category"><CategoryOptions categories={[BOOKS, SPACE]} /></select>);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Books', 'Space (hidden)']);
  });

  it('tells CSV writers which ids to use', async () => {
    mockFetch(() => json(200, { categories: [BOOKS, SPACE] }));
    renderElement(<ImportDialog onClose={() => undefined} onImported={() => undefined} />);
    expect((await screen.findByText('space')).closest('li')).toHaveTextContent('space Space (hidden)');
  });

  it('shows how many questions of a live pool are paused', async () => {
    const pool = { id: 3, name: 'Finals', active: false, questions: 8, usable: 5, paused: 3, levels: { easy: 5, medium: 0, hard: 0 } };
    mockFetch((c) => (c.path === '/v1/admin/live-pools' ? json(200, { pools: [pool], perGame: 7 }) : json(200, { categories: [] })));
    renderElement(<LivePoolsPage />);
    expect(await screen.findByText('5 of 8 (3 paused)')).toBeInTheDocument();
  });

  it('names a duel by its category, mixes included', () => {
    expect(topicName([SPACE], 'space')).toBe('Space');
    expect(topicName([SPACE], 'mixed')).toBe('Mixed');
    expect(topicName(undefined, 'gone')).toBe('gone');
  });
});
