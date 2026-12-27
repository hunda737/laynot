import { useState } from 'react';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input } from '@/components/fields';

interface Props {
  title: string;
  confirmLabel: string;
  initial?: string;
  loading?: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

/** Ask for a pool's name. */
export function NameDialog({ title, confirmLabel, initial = '', loading, onConfirm, onCancel }: Props) {
  const [name, setName] = useState(initial);
  const value = name.trim();
  return (
    <Dialog
      open
      onClose={onCancel}
      title={title}
      dismissible={!loading}
      footer={
        <>
          <Button onClick={onCancel} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!value} loading={loading} onClick={() => onConfirm(value)}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value && !loading) onConfirm(value);
        }}
      >
        <Input label="Name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </form>
    </Dialog>
  );
}
