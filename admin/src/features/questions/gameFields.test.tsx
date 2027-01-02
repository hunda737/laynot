import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CATEGORIES, makeDetail } from '@/test/fixtures';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { QuestionEditPage } from './QuestionEditor';
import { diffContent, normalizeContent, normalizeTags, questionSchema, toFormValues } from './questionSchema';
import { makeQuestion } from '@/test/fixtures';

const routes = [
  { path: '/questions/:id/edit', element: <QuestionEditPage /> },
  { path: '/questions/:id', element: <div>detail page</div> },
];

function server(question = makeDetail(), onPatch?: () => Response) {
  const api = mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/questions/gen-1' && call.method === 'GET') return json(200, question);
    if (call.path === '/v1/admin/questions/gen-1' && call.method === 'PATCH') return onPatch ? onPatch() : json(200, question);
    if (call.path === '/v1/admin/pictures/link') return json(201, { key: 'b'.repeat(32) });
    if (call.path === '/v1/admin/pictures') return json(201, { key: 'a'.repeat(32) });
    return apiError(404, 'not_found');
  });
  return { calls: api.calls, patch: () => api.calls.filter((c) => c.method === 'PATCH') };
}

describe('game fields in the editor', () => {
  it('sends tags, a group, an expiry date as the end of that day, and the level lock', async () => {
    const s = server();
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await user.type(await screen.findByLabelText('Tags'), 'Rivers, ethiopia, rivers');
    await user.type(screen.getByLabelText('Group'), 'twin-9');
    await user.type(screen.getByLabelText('Expires'), '2026-12-31');
    await user.click(screen.getByRole('switch', { name: /lock level/i }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(s.patch()).toHaveLength(1));
    expect(s.patch()[0].body).toEqual({
      version: 3,
      tags: ['rivers', 'ethiopia'], // lower-cased and de-duplicated, as the server stores them
      groupId: 'twin-9',
      expiresAt: '2026-12-31T23:59:59Z',
      levelLocked: true,
    });
  });

  it('saves an uploaded picture, and removing one', async () => {
    const s = server(makeDetail({ picture: '' }), () => json(200, makeQuestion({ picture: 'a'.repeat(32), version: 4 })));
    const user = userEvent.setup();
    const first = renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    await user.upload(await screen.findByLabelText('Picture file'), new File(['x'], 'badge.png', { type: 'image/png' }));
    await screen.findByAltText('Picture for this question');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(s.patch()).toHaveLength(1));
    expect(s.patch()[0].body).toEqual({ version: 3, picture: 'a'.repeat(32) });
    first.unmount();

    const again = server(makeDetail({ picture: 'a'.repeat(32) }));
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    await user.click(await screen.findByRole('button', { name: 'Remove picture' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(again.patch()).toHaveLength(1));
    expect(again.patch()[0].body).toEqual({ version: 3, picture: '' });
  });

  it('saves a picture from a link, and Enter in the link does not save the question', async () => {
    const s = server(makeDetail({ picture: '' }));
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    const field = await screen.findByLabelText('Or paste a picture link');
    await user.type(field, 'badge.png{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('starting with https://');
    await user.clear(field);
    await user.type(field, 'https://pictures.test/badge.png{Enter}');
    await screen.findByAltText('Picture for this question');
    expect(field).toHaveValue('');
    expect(s.calls.find((c) => c.path === '/v1/admin/pictures/link')?.body).toEqual({ url: 'https://pictures.test/badge.png' });
    expect(s.patch()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(s.patch()).toHaveLength(1));
    expect(s.patch()[0].body).toEqual({ version: 3, picture: 'b'.repeat(32) });
  });

  it('removes an expiry with its own flag, since null looks like "unchanged" to the server', async () => {
    const s = server(makeDetail({ expiresAt: '2026-12-31T23:59:59Z' }));
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    const expires = await screen.findByLabelText('Expires');
    expect(expires).toHaveValue('2026-12-31');
    await user.clear(expires);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(s.patch()).toHaveLength(1));
    expect(s.patch()[0].body).toEqual({ version: 3, clearExpiry: true });
  });

  it('keeps a trailing comma while the editor is still typing tags', async () => {
    server();
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    const tags = await screen.findByLabelText('Tags');
    await user.type(tags, 'rivers,');
    expect(tags).toHaveValue('rivers,');
  });

  it("shows a warning when reserving a question that players have already seen", async () => {
    server(makeDetail(), () => json(200, { ...makeQuestion({ daily: true }), exposure: { players: 42 } }));
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    await user.click(await screen.findByRole('switch', { name: /reserve for the daily challenge/i }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/42 players have already seen this question/i)).toBeInTheDocument();
  });
});

describe('question schema', () => {
  const base = toFormValues(makeQuestion());

  it('accepts the defaults and rejects too many or too long tags and groups', () => {
    expect(questionSchema.safeParse(base).success).toBe(true);
    expect(questionSchema.safeParse({ ...base, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }).success).toBe(false);
    expect(questionSchema.safeParse({ ...base, tags: ['x'.repeat(41)] }).success).toBe(false);
    expect(questionSchema.safeParse({ ...base, groupId: 'g'.repeat(65) }).success).toBe(false);
    expect(questionSchema.safeParse({ ...base, expiresAt: '31/12/2026' }).success).toBe(false);
    expect(questionSchema.safeParse({ ...base, expiresAt: '2026-12-31' }).success).toBe(true);
  });

  it('normalises tags like the server and only diffs what changed', () => {
    expect(normalizeTags([' Rivers ', 'rivers', '', 'CITIES'])).toEqual(['rivers', 'cities']);
    const q = makeQuestion({ tags: ['rivers'], groupId: 'g1', expiresAt: '2026-12-31T23:59:59Z' });
    // The same data, however the server spelled it, is no change.
    expect(diffContent(q, toFormValues(q))).toEqual({});
    expect(diffContent(q, { ...toFormValues(q), tags: ['Rivers', 'lakes'] })).toEqual({ tags: ['rivers', 'lakes'] });
    expect(normalizeContent(toFormValues(q)).expiresAt).toBe('2026-12-31');
  });
});
