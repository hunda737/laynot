import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QuestionDetail } from '@/api/types';
import { CATEGORIES, makeDetail } from '@/test/fixtures';
import type { RecordedCall } from '@/test/helpers';
import { apiError, json, makeUser, mockFetch } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { QuestionEditPage, QuestionEditor } from './QuestionEditor';

const routes = [
  { path: '/questions/new', element: <QuestionEditor /> },
  { path: '/questions/:id/edit', element: <QuestionEditPage /> },
  { path: '/questions/:id', element: <div>detail page</div> },
  { path: '/questions', element: <div>list page</div> },
];

/** A fake server holding one question. `onPatch` decides each PATCH's answer. */
function server(opts: { question?: QuestionDetail; onPatch?: (call: RecordedCall, n: number) => Response } = {}) {
  const state = { question: opts.question ?? makeDetail() };
  let patches = 0;
  const api = mockFetch((call) => {
    if (call.path === '/v1/admin/categories') return json(200, { categories: CATEGORIES });
    if (call.path === '/v1/admin/questions/gen-1' && call.method === 'GET') return json(200, state.question);
    if (call.path === '/v1/admin/questions/gen-1' && call.method === 'PATCH') {
      patches += 1;
      return opts.onPatch ? opts.onPatch(call, patches) : json(200, state.question);
    }
    return apiError(404, 'not_found');
  });
  return { api, state, patchCalls: () => api.calls.filter((c) => c.method === 'PATCH') };
}

const field = (re: RegExp) => screen.findByLabelText(re);

async function replaceText(label: RegExp, text: string) {
  const user = userEvent.setup();
  const input = await field(label);
  await user.clear(input);
  await user.type(input, text);
}

describe('<QuestionEditor> editing', () => {
  it('sends only the changed fields plus the version it loaded', async () => {
    const s = server({ onPatch: () => json(200, makeDetail({ version: 4 })) });
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await replaceText(/question text \(english\)/i, 'What is the capital city of Ethiopia?');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(s.patchCalls()).toHaveLength(1));
    expect(s.patchCalls()[0].body).toEqual({
      version: 3,
      // A changed object goes whole, so the untouched Amharic text rides along. Nothing else is sent.
      text: { en: 'What is the capital city of Ethiopia?', am: 'የኢትዮጵያ ዋና ከተማ ማን ናት?' },
    });
    expect(await screen.findByText('detail page')).toBeInTheDocument();
  });

  it('keeps Save disabled until something changes, and shows the category that was saved', async () => {
    server();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeDisabled();
    // The select shows the saved category even though the options loaded after the question.
    expect(screen.getByLabelText('Category')).toHaveValue('gen');
  });

  it('maps a server question_invalid message back onto the matching field', async () => {
    server({ onPatch: () => apiError(400, 'question_invalid', 'text.am is longer than 300 characters; something odd') });
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await replaceText(/question text \(english\)/i, 'Changed?');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save changes' }));

    const am = await field(/question text \(አማርኛ\)/i);
    await waitFor(() => expect(am).toHaveAccessibleDescription(/longer than 300 characters/i));
    // A message that isn't about one field goes in the banner.
    expect(screen.getByText('something odd')).toBeInTheDocument();
  });

  it('explains a read-only question to an editor, with no way to save', async () => {
    server({ question: makeDetail({ status: 'published' }) });
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    expect(await screen.findByText('Read-only')).toBeInTheDocument();
    expect(screen.getByText(/only an admin can change it/i)).toBeInTheDocument();
    expect(await field(/question text \(english\)/i)).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('lets an admin edit a published question, with a warning that it goes live', async () => {
    server({ question: makeDetail({ status: 'published' }) });
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'admin' }) });
    expect(await screen.findByText(/changes reach players immediately/i)).toBeInTheDocument();
    expect(await field(/question text \(english\)/i)).not.toHaveAttribute('readonly');
  });

  it('warns before leaving with unsaved changes', async () => {
    server();
    const user = userEvent.setup();
    const { router } = renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await replaceText(/question text \(english\)/i, 'Edited but not saved');
    await user.click(screen.getByRole('link', { name: 'Cancel' }));

    const dialog = await screen.findByRole('dialog', { name: /discard unsaved changes/i });
    expect(router.state.location.pathname).toBe('/questions/gen-1/edit'); // still here
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(router.state.location.pathname).toBe('/questions/gen-1/edit');

    await user.click(screen.getByRole('link', { name: 'Cancel' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /discard and leave/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/questions/gen-1'));
  });
});

describe('<QuestionEditor> version conflict', () => {
  const conflict = () => apiError(409, 'version_conflict', 'someone saved this question first (now version 4)');

  it('shows the conflict dialog, and "Reload their version" replaces the form with what was saved', async () => {
    const s = server({ onPatch: () => conflict() });
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await replaceText(/question text \(english\)/i, 'My version of the text?');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    const dialog = await screen.findByRole('dialog', { name: /someone saved this question while you were editing/i });
    // Meanwhile their save is what the server now has.
    s.state.question = makeDetail({ version: 4, text: { en: 'Their version of the text?', am: 'የእነሱ ጽሑፍ?' } });
    await user.click(within(dialog).getByRole('button', { name: 'Reload their version' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /someone saved/i })).not.toBeInTheDocument());
    expect(await field(/question text \(english\)/i)).toHaveValue('Their version of the text?');
    expect(s.patchCalls()).toHaveLength(1); // reloading saves nothing
  });

  it('"Keep my changes" saves them on top of the new version without undoing their other edits', async () => {
    const s = server({
      onPatch: (_call, n) => (n === 1 ? conflict() : json(200, makeDetail({ version: 5 }))),
    });
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });

    await replaceText(/question text \(english\)/i, 'My version of the text?');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const dialog = await screen.findByRole('dialog', { name: /someone saved/i });

    // They changed the FACT (a field I never touched) and moved the question to version 4.
    s.state.question = makeDetail({ version: 4, fact: { en: 'Their new fact.', am: 'አዲስ እውነታ።' } });
    await user.click(within(dialog).getByRole('button', { name: /keep my changes/i }));

    await waitFor(() => expect(s.patchCalls()).toHaveLength(2));
    const second = s.patchCalls()[1].body as Record<string, unknown>;
    expect(second.version).toBe(4); // on top of the NEW version
    expect(second.text).toEqual({ en: 'My version of the text?', am: 'የኢትዮጵያ ዋና ከተማ ማን ናት?' });
    expect(second).not.toHaveProperty('fact'); // their fact edit is not overwritten
    expect(Object.keys(second).sort()).toEqual(['text', 'version']);
    expect(await screen.findByText('detail page')).toBeInTheDocument();
  });

  it('can be dismissed only by choosing one of the two options', async () => {
    server({ onPatch: () => conflict() });
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/gen-1/edit', routes, user: makeUser({ role: 'editor' }) });
    await replaceText(/question text \(english\)/i, 'Changed?');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByRole('dialog', { name: /someone saved/i });
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: /someone saved/i })).toBeInTheDocument();
  });
});

describe('<QuestionEditor> creating', () => {
  it('validates in the browser and sends nothing when fields are missing', async () => {
    const api = mockFetch((call) => (call.path === '/v1/admin/categories' ? json(200, { categories: CATEGORIES }) : apiError(500, 'internal')));
    const user = userEvent.setup();
    renderRoutes({ route: '/questions/new', routes, user: makeUser({ role: 'editor' }) });

    await user.click(await screen.findByRole('button', { name: 'Create draft' }));

    expect((await screen.findAllByText('Required')).length).toBeGreaterThan(8);
    expect(screen.getByText('Choose a category')).toBeInTheDocument();
    expect(screen.getByText('Choose a difficulty')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('labels the first choice as the correct answer and shows a counter against each limit', async () => {
    mockFetch((call) => (call.path === '/v1/admin/categories' ? json(200, { categories: CATEGORIES }) : apiError(500, 'internal')));
    renderRoutes({ route: '/questions/new', routes, user: makeUser({ role: 'editor' }) });
    expect(await screen.findByRole('group', { name: /correct answer/i })).toBeInTheDocument();
    for (const n of [1, 2, 3]) expect(screen.getByRole('group', { name: new RegExp(`wrong answer ${n}`, 'i') })).toBeInTheDocument();
    expect(screen.getAllByText('0/120')).toHaveLength(8); // 4 choices x 2 languages
    expect(screen.getAllByText('0/300')).toHaveLength(2);
    expect(screen.getAllByText('0/500')).toHaveLength(2);
  });
});
