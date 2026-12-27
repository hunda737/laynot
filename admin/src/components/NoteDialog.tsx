import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Textarea } from './fields';

interface NoteDialogProps {
  open: boolean;
  title: string;
  /** What will happen, shown above the note field. */
  children: ReactNode;
  confirmLabel: string;
  loading?: boolean;
  /** Called with the trimmed note. The button stays disabled until there is one. */
  onConfirm: (note: string) => void;
  onCancel: () => void;
}

/** A destructive action that needs a written reason, as with rejecting a question. */
export function NoteDialog({ open, title, children, confirmLabel, loading = false, onConfirm, onCancel }: NoteDialogProps) {
  const [note, setNote] = useState('');
  const trimmed = note.trim();
  const close = () => {
    setNote('');
    onCancel();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      dismissible={!loading}
      footer={
        <>
          <Button onClick={close} disabled={loading}>
            Cancel
          </Button>
          <Button variant="danger" disabled={trimmed.length === 0} loading={loading} onClick={() => onConfirm(trimmed)}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-slate-700">
        <div>{children}</div>
        <Textarea label="Why? (required)" value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
      </div>
    </Dialog>
  );
}
