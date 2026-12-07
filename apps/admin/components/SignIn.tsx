'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { safeNext, sendCode, toE164, verifyCode } from '../lib/client/auth';
import { useConfig } from './context';

/** Phone, then the 6-digit code (FR-ADM-01). Cloudflare Access is in front of this page (T6.3). */
export function SignIn() {
  const config = useConfig();
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const codeRef = useRef<HTMLInputElement>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [phone, setPhone] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (phone) codeRef.current?.focus();
  }, [phone]);

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    const e164 = toE164(phoneInput);
    if (!e164) return setError('Enter a 10-digit Indian mobile number.');
    setBusy(true);
    setError(null);
    const r = await sendCode(config, e164);
    setBusy(false);
    if (r.ok) setPhone(e164);
    else setError(r.message);
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (!phone || !/^\d{6}$/.test(code)) return setError('Enter the 6-digit code.');
    setBusy(true);
    setError(null);
    const r = await verifyCode(config, phone, code);
    setBusy(false);
    if (r.ok) router.replace(next);
    else setError(r.message);
  }

  return (
    <main className="signin">
      <p className="wordmark">Flatrimony Admin</p>
      <h1>Sign in</h1>
      {!phone ? (
        <form onSubmit={requestCode} className="stack">
          <label htmlFor="phone">Your mobile number</label>
          <input
            id="phone"
            data-testid="phone"
            inputMode="numeric"
            autoComplete="tel-national"
            value={phoneInput}
            onChange={(e) => setPhoneInput(e.target.value)}
          />
          <button type="submit" className="primary" disabled={busy} data-testid="send-code">
            Send code
          </button>
        </form>
      ) : (
        <form onSubmit={confirm} className="stack">
          <label htmlFor="code">6-digit code sent to your phone</label>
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
              setPhone(null);
              setCode('');
              setError(null);
            }}
          >
            Use another number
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
