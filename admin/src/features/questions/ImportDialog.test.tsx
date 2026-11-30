import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ImportReport } from '@/api/types';
import { apiError, json, mockFetch } from '@/test/helpers';
import { renderElement } from '@/test/render';
import { ImportDialog } from './ImportDialog';
import { templateCsv } from './importTemplate';

const IMPORT_PATH = '/v1/admin/questions/import';

const report = (over: Partial<ImportReport> = {}): ImportReport => ({ rows: 3, created: 0, dryRun: true, errors: [], ...over });

function csvFile(text = templateCsv(), name = 'questions.csv') {
  return new File([text], name, { type: 'text/csv' });
}

async function choose(file: File) {
  await userEvent.setup().upload(screen.getByLabelText('CSV file'), file);
}

function setup(handler: Parameters<typeof mockFetch>[0]) {
  const api = mockFetch(handler);
  const onImported = vi.fn();
  const onClose = vi.fn();
  renderElement(<ImportDialog onClose={onClose} onImported={onImported} />);
  return { api, onImported, onClose, imports: () => api.calls.filter((c) => c.path === IMPORT_PATH) };
}

describe('<ImportDialog>', () => {
  it('checks the file first, then imports the same CSV for real', async () => {
    const s = setup((call) =>
      call.url.searchParams.get('dryRun') === 'true' ? json(200, report()) : json(200, report({ created: 3, dryRun: false })),
    );
    const importButton = screen.getByRole('button', { name: 'Import' });
    expect(importButton).toBeDisabled();

    await choose(csvFile('a,b\n1,2\n'));
    const ready = await screen.findByRole('button', { name: 'Import 3 questions' });
    expect(ready).toBeEnabled();
    expect(screen.getByText(/3 questions are ready to import/)).toBeInTheDocument();

    // The check sent the file as raw CSV and asked for a dry run.
    expect(s.imports()).toHaveLength(1);
    expect(s.imports()[0].url.searchParams.get('dryRun')).toBe('true');
    expect(s.imports()[0].headers['Content-Type']).toBe('text/csv');
    expect(s.imports()[0].body).toBe('a,b\n1,2\n');

    await userEvent.setup().click(ready);
    await waitFor(() => expect(s.onImported).toHaveBeenCalledTimes(1));
    expect(s.imports()).toHaveLength(2);
    expect(s.imports()[1].url.searchParams.has('dryRun')).toBe(false);
    expect(s.imports()[1].body).toBe('a,b\n1,2\n');
  });

  it('lists every problem with its row and keeps Import disabled', async () => {
    const s = setup(() =>
      json(200, report({ errors: [{ row: 0, message: 'the header is missing: fact_en' }, { row: 4, message: 'difficulty must be easy, medium or hard' }] })),
    );
    await choose(csvFile());

    expect(await screen.findByText(/Fix 2 problems/)).toBeInTheDocument();
    expect(screen.getByText('File')).toBeInTheDocument();
    expect(screen.getByText('Row 4')).toBeInTheDocument();
    expect(screen.getByText('difficulty must be easy, medium or hard')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
    expect(s.onImported).not.toHaveBeenCalled();
  });

  it('shows the report when the real import is refused with a 422', async () => {
    const problems = [{ row: 2, message: 'a question with this text (text_en) is already in the bank' }];
    const s = setup((call) =>
      call.url.searchParams.get('dryRun') === 'true' ? json(200, report()) : json(422, report({ dryRun: false, errors: problems })),
    );
    await choose(csvFile());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Import 3 questions' }));

    expect(await screen.findByText(problems[0].message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
    expect(s.onImported).not.toHaveBeenCalled();
  });

  it('shows a server failure instead of a report', async () => {
    setup(() => apiError(403, 'forbidden', 'only editors can import'));
    await choose(csvFile());
    expect(await screen.findByText('only editors can import')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it('refuses a file over the size limit without calling the server', async () => {
    const s = setup(() => json(200, report()));
    const big = csvFile('x');
    Object.defineProperty(big, 'size', { value: 3 * 1024 * 1024 });
    await choose(big);
    expect(await screen.findByText(/larger than 2 MB/)).toBeInTheDocument();
    expect(s.imports()).toHaveLength(0);
  });
});
