import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import * as authApi from '@/api/auth';
import { Button } from '@/components/Button';
import { Input } from '@/components/fields';
import { Notice } from '@/components/feedback';
import { friendlyMessage } from '@/lib/errors';
import { useAuth } from './AuthProvider';

const RESEND_SECONDS = 60;

/** Only follow same-site paths, so a crafted ?next= can't send someone elsewhere. */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : '/dashboard';
}

export function LoginPage() {
  const { status, endedReason, clearEndedReason, signIn } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params.get('next'));

  const [step, setStep] = useState<'password' | 'phone' | 'code'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  if (status === 'authenticated') return <Navigate to={next} replace />;

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    clearEndedReason();
    setBusy(true);
    try {
      await authApi.requestOtp(phone.trim());
      setStep('code');
      setCode('');
      setWait(RESEND_SECONDS);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function show(next: 'password' | 'phone') {
    setStep(next);
    setPassword('');
    setError(null);
  }

  async function signInWithPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    clearEndedReason();
    setBusy(true);
    try {
      await signIn(await authApi.loginPassword(username.trim(), password));
      navigate(next, { replace: true });
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const session = await authApi.verifyOtp(phone.trim(), code.trim());
      await signIn(session);
      navigate(next, { replace: true });
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">Laynot Admin</h1>
        <p className="mt-1 text-sm text-slate-500">{step === 'password' ? 'Sign in to continue.' : 'Sign in with the phone number you shared with the Laynot bot.'}</p>

        <div className="mt-4 space-y-3">
          {endedReason && !error && <Notice tone="warning">{endedReason}</Notice>}
          {error && (
            <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </div>
          )}
        </div>

        {step === 'password' && (
          <form onSubmit={signInWithPassword} className="mt-4 space-y-4">
            <Input label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
            <Input label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!username.trim() || !password}>
              Sign in
            </Button>
          </form>
        )}

        {step === 'phone' && (
          <form onSubmit={sendCode} className="mt-4 space-y-4">
            <Input
              label="Phone number"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              placeholder="0911 234 567"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              hint="An Ethiopian mobile number, e.g. 0911 234 567 or +251 911 234 567."
              required
              autoFocus
            />
            <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!phone.trim()}>
              Send code
            </Button>
          </form>
        )}

        {step === 'code' && (
          <form onSubmit={verify} className="mt-4 space-y-4">
            <p className="text-sm text-slate-600">
              If <span className="font-medium">{phone}</span> belongs to a staff account, the Laynot bot has sent a 6-digit code in
              Telegram.{' '}
              <button type="button" className="text-indigo-600 underline max-lg:min-h-11" onClick={() => show('phone')}>
                Change
              </button>
            </p>
            <Input
              label="Code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              required
              autoFocus
            />
            <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={code.length !== 6}>
              Sign in
            </Button>
            <Button className="w-full" disabled={wait > 0 || busy} onClick={() => void sendCode()}>
              {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
            </Button>
            <p className="text-xs text-slate-500">
              No code? Open the Laynot bot in Telegram, start it, and share this phone number from the app. An admin must also have
              given you access.
            </p>
          </form>
        )}

        <p className="mt-4 text-center text-sm">
          <button type="button" className="text-indigo-600 underline max-lg:min-h-11" disabled={busy} onClick={() => show(step === 'password' ? 'phone' : 'password')}>
            {step === 'password' ? 'Use a Telegram code instead' : 'Use a username and password'}
          </button>
        </p>

        {import.meta.env.DEV && step !== 'password' && (
          <p className="mt-5 border-t border-slate-100 pt-3 text-xs text-slate-400">
            Local dev: with <code>LOGIN_CODES=console</code> (the default) the code is printed in the backend's log, not sent in Telegram.
          </p>
        )}
      </div>
    </main>
  );
}
