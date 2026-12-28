import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { setOwnPassword } from '@/api/auth';
import { acceptSession } from '@/api/client';
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
import { Input } from '@/components/fields';
import { useToast } from '@/components/Toast';
import { friendlyMessage } from '@/lib/errors';
import { useCurrentUser } from './AuthProvider';

export const PASSWORD_MIN = 10;
export const PASSWORD_HINT = `At least ${PASSWORD_MIN} characters. A few unrelated words work well.`;

/** Set or change your own password. Someone who has only used Telegram codes also picks a username here. */
export function PasswordDialog({ onClose }: { onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const has = !!user.username;
  const [username, setUsername] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');

  const save = useMutation({
    mutationFn: () => setOwnPassword(has ? { currentPassword: current, newPassword: next } : { username: username.trim(), newPassword: next }),
    onSuccess: (session) => {
      acceptSession(session);
      toast.success('Password saved. Other devices were signed out.');
      onClose();
    },
  });
  const differs = again !== '' && again !== next;
  const ready = (has ? current !== '' : username.trim() !== '') && next.length >= PASSWORD_MIN && again === next;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !save.isPending) save.mutate();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={has ? 'Change password' : 'Set a password'}
      dismissible={!save.isPending}
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="own-password" variant="primary" disabled={!ready} loading={save.isPending}>
            Save password
          </Button>
        </>
      }
    >
      <form id="own-password" onSubmit={submit} className="space-y-4">
        {save.isError && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
            {friendlyMessage(save.error)}
          </p>
        )}
        {has ? (
          <>
            {/* Lets a password manager know which login this is. */}
            <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />
            <Input label="Current password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </>
        ) : (
          <Input label="Username" autoComplete="username" autoCapitalize="none" maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} hint="3 to 32 letters, digits, dots, dashes or underscores." />
        )}
        <Input label="New password" type="password" autoComplete="new-password" maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} hint={PASSWORD_HINT} />
        <Input label="New password again" type="password" autoComplete="new-password" maxLength={128} value={again} onChange={(e) => setAgain(e.target.value)} error={differs ? 'The two passwords are different.' : undefined} />
      </form>
    </Dialog>
  );
}
