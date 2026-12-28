'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cleanEmail, safeNext, sendCode, verifyCode } from '../lib/client/auth';
import { useConfig } from './context';

/** Email, then the 6-digit code (FR-ADM-01). Cloudflare Access is in front of this page (T6.3). */
export function SignIn() {
  const config = useConfig();
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const codeRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const [email, setEmail] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (email) codeRef.current?.focus();
  }, [email]);

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    const address = cleanEmail(typed);
    if (!address) return setError('Enter a valid email address.');
    setBusy(true);
    setError(null);
    const r = await sendCode(config, address);
    setBusy(false);
    if (r.ok) setEmail(address);
    else setError(r.message);
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!email || !/^\d{6}$/.test(code)) return setError('Enter the 6-digit code.');
    setBusy(true);
    setError(null);
    const r = await verifyCode(config, email, code);
    setBusy(false);
    if (r.ok) router.replace(next);
    else setError(r.message);
  }

  return (
    <main className="signin">
      <p className="wordmark">Flatrimony Admin</p>
      <h1>Sign in</h1>
      {!email ? (
        <form onSubmit={requestCode} className="stack" noValidate>
          <label htmlFor="email">Your work email</label>
          <input
            id="email"
            data-testid="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <button type="submit" className="primary" disabled={busy} data-testid="send-code">
            Send code
          </button>
        </form>
      ) : (
        <form onSubmit={confirm} className="stack">
          <label htmlFor="code">6-digit code sent to your email</label>
          <input
            id="code"
            ref={codeRef}
            data-testid="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" className="primary" disabled={busy} data-testid="verify">
            Sign in
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setEmail(null);
              setCode('');
              setError(null);
            }}
          >
            Use another email
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </main>
  );
}
