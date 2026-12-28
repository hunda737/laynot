import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { removeUserLogin, setUserLogin } from '@/api/users';
import type { User } from '@/api/types';
import { PASSWORD_HINT, PASSWORD_MIN } from '@/auth/PasswordDialog';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input } from '@/components/fields';
import { friendlyMessage } from '@/lib/errors';

interface Props {
  user: User;
  name: string;
  onSaved: (saved: User) => void;
  onClose: () => void;
}

/** An admin gives a member of staff a username and password, changes them, or takes them away. */
export function LoginDialog({ user, name, onSaved, onClose }: Props) {
  const [username, setUsername] = useState(user.username ?? '');
  const [password, setPassword] = useState('');
  const save = useMutation({ mutationFn: () => setUserLogin(user.id, username.trim(), password), onSuccess: onSaved });
  const remove = useMutation({ mutationFn: () => removeUserLogin(user.id), onSuccess: onSaved });
  const busy = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;
  const ready = username.trim() !== '' && password.length >= PASSWORD_MIN;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    remove.reset();
    save.mutate();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Login for ${name}`}
      dismissible={!busy}
      footer={
        <>
          {user.username && (
            <Button
              variant="danger"
              className="mr-auto"
              disabled={busy}
              loading={remove.isPending}
              onClick={() => {
                save.reset();
                remove.mutate();
              }}
            >
              Remove login
            </Button>
          )}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="user-login" variant="primary" disabled={!ready || busy} loading={save.isPending}>
            Save login
          </Button>
        </>
      }
    >
      <form id="user-login" onSubmit={submit} className="space-y-4" autoComplete="off">
        {error && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
            {friendlyMessage(error)}
          </p>
        )}
        <Input label="Username" autoComplete="off" autoCapitalize="none" maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} hint="3 to 32 letters, digits, dots, dashes or underscores." />
        <Input label={user.username ? 'New password' : 'Password'} type="text" autoComplete="off" spellCheck={false} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} hint={PASSWORD_HINT} />
        <p className="text-slate-500">
          You can read the password here so you can pass it on. It is not shown again, and they can change it after signing in. Saving or removing a login signs them out everywhere.
        </p>
      </form>
    </Dialog>
  );
}
