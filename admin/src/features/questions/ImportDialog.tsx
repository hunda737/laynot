import { useId, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { importQuestions } from '@/api/questions';
import type { ImportReport, PoolRef } from '@/api/types';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Notice } from '@/components/feedback';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, downloadTemplate } from './importTemplate';
import { invalidateQuestions, useCategories } from './queries';

interface Props {
  /** The live pool the questions are written for, if any. */
  pool?: PoolRef;
  onClose: () => void;
  /** Called after questions were created, so the page can show the new drafts. */
  onImported: () => void;
}

/**
 * Upload a CSV of questions. Picking a file checks it on the server (a dry run) and shows what is
 * wrong or how many questions are ready. Importing sends the same file again and creates drafts.
 * Mounted only while open, so every visit starts clean.
 */
export function ImportDialog({ pool, onClose, onImported }: Props) {
  const qc = useQueryClient();
  const toast = useToast();
  const inputId = useId();
  const categories = useCategories();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const check = useMutation({
    mutationFn: (text: string) => importQuestions(text, true, pool?.id),
    onSuccess: setReport,
  });
  const run = useMutation({
    mutationFn: (text: string) => importQuestions(text, false, pool?.id),
    onSuccess: (rep) => {
      if (rep.errors.length > 0) {
        // The bank changed since the check (for example someone added the same question).
        setReport(rep);
        return;
      }
      toast.success(`${formatNumber(rep.created)} ${rep.created === 1 ? 'draft' : 'drafts'} created from ${file?.name ?? 'the file'}`);
      invalidateQuestions(qc);
      onImported();
    },
  });

  const busy = check.isPending || run.isPending;
  const ready = !!file && !!report && report.errors.length === 0 && report.rows > 0;
  const serverError = check.error ?? run.error;

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = ''; // picking the same file again after fixing it must fire onChange
    if (!picked) return;
    setReport(null);
    setFile(null);
    check.reset();
    run.reset();
    if (picked.size > MAX_IMPORT_BYTES) {
      setProblem(`${picked.name} is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`);
      return;
    }
    setProblem(null);
    let text: string;
    try {
      text = await picked.text();
    } catch {
      setProblem(`Couldn't read ${picked.name}.`);
      return;
    }
    setFile({ name: picked.name, text });
    check.mutate(text);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={pool ? `Import questions into “${pool.name}”` : 'Import questions from CSV'}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!ready} loading={run.isPending} onClick={() => file && run.mutate(file.text)}>
            {ready && report ? `Import ${formatNumber(report.rows)} ${report.rows === 1 ? 'question' : 'questions'}` : 'Import'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {pool && <p>These questions will be for live rooms only: not in Topic Play, practice, duels or the Daily Challenge. Leave the “daily” column empty or “no”.</p>}
        <p>
          One row per question, up to {MAX_IMPORT_ROWS}. The <code className="rounded bg-slate-100 px-1">correct_en</code> and{' '}
          <code className="rounded bg-slate-100 px-1">correct_am</code> columns hold the right answer; the app shuffles the choices. Questions are added as drafts and
          go through review like any other. For a flag question, put the country code (such as <code className="rounded bg-slate-100 px-1">et</code>) in the{' '}
          <code className="rounded bg-slate-100 px-1">picture</code> column. For any other picture, put its web link there: the address of a JPG or PNG up to 2 MB, starting with https://. Save from Excel or Sheets as <strong>CSV UTF-8</strong> so the Amharic text survives.
        </p>
        {categories.data && (
          <details>
            <summary className="cursor-pointer font-medium">
              What to write in the <code className="rounded bg-slate-100 px-1">category</code> column
            </summary>
            <ul className="mt-2 grid max-h-40 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto max-md:max-h-none">
              {categories.data.map((c) => (
                <li key={c.id}>
                  <code className="rounded bg-slate-100 px-1">{c.id}</code> {c.name.en}
                  {c.hidden && ' (hidden)'}
                </li>
              ))}
            </ul>
          </details>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={downloadTemplate}>
            Download template
          </Button>
          <label htmlFor={inputId} className="sr-only">
            CSV file
          </label>
          <input
            id={inputId}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void onPick(e)}
            disabled={busy}
            className="min-w-0 flex-1 text-sm max-md:basis-full file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-800 hover:file:bg-slate-50"
          />
        </div>

        {check.isPending && (
          <p role="status" className="text-slate-500">
            Checking {file?.name}… Files with picture links can take up to two minutes.
          </p>
        )}

        {problem && (
          <p role="alert" className="text-red-700">
            {problem}
          </p>
        )}

        {serverError && (
          <p role="alert" className="text-red-700">
            {friendlyMessage(serverError)}
          </p>
        )}

        {report && report.errors.length === 0 && (
          <Notice title={`${file?.name ?? 'The file'} looks good`}>
            {formatNumber(report.rows)} {report.rows === 1 ? 'question is' : 'questions are'} ready to import.
          </Notice>
        )}

        {report && report.errors.length > 0 && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 text-red-900">
            <p className="px-3 py-2 font-medium">
              Nothing was imported. Fix {formatNumber(report.errors.length)} {report.errors.length === 1 ? 'problem' : 'problems'} and choose the file again.
            </p>
            <ul className="max-h-64 divide-y divide-red-100 overflow-y-auto max-md:max-h-none border-t border-red-100">
              {report.errors.map((e, i) => (
                <li key={i} className="flex gap-3 px-3 py-1.5">
                  <span className="w-14 shrink-0 font-mono text-xs leading-5 text-red-700">{e.row > 0 ? `Row ${e.row}` : 'File'}</span>
                  <span>{e.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}
