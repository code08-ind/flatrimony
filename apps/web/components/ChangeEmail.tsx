'use client';

import { useEffect, useState } from 'react';
import { cleanEmail, fetchWithTimeout, sanitiseCode, verifyFailure } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { problemCode } from '../lib/client/api';
import { useConfig, useT } from '../lib/client/app-context';
import { verifyEmailChange } from '../lib/client/auth';
import { Button, Notice } from './ui';

type Step = 'idle' | 'new' | 'codes' | 'done';

/**
 * Change the email address on the website (FR-AUTH-03; docs/05 §2), as on Android: a code to BOTH
 * addresses. Supabase Auth sends them (asked by this site's server, which holds the session:
 * /api/email) and changes the address only when both are right; the browser checks them with
 * Supabase. Addresses stay in this page's memory only.
 */
export function ChangeEmail() {
  const { t } = useT();
  const config = useConfig();
  const [current, setCurrent] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('idle');
  const [typed, setTyped] = useState('');
  const [next, setNext] = useState('');
  const [oldCode, setOldCode] = useState('');
  const [newCode, setNewCode] = useState('');
  /** The current address's code was right: only the new one is still to check. */
  const [oldDone, setOldDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  useEffect(() => {
    void fetchWithTimeout('/api/email', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ email: string | null }>) : null))
      .then((b) => setCurrent(b?.email ?? null))
      .catch(() => setCurrent(null));
  }, []);

  const reset = () => {
    setStep('idle');
    setTyped('');
    setOldCode('');
    setNewCode('');
    setOldDone(false);
    setError(null);
  };
  const fail = (key: MessageKey) => {
    setBusy(false);
    setError(key);
  };

  const send = async () => {
    if (busy) return;
    const email = cleanEmail(typed);
    if (!email) return setError('auth.email.invalid');
    if (email === current) return setError('emailChange.errors.same');
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithTimeout('/api/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const code = problemCode(await res.json().catch(() => null));
        if (code === 'auth.email_in_use') return fail('emailChange.errors.inUse');
        if (code === 'auth.rate_limited') return fail('auth.errors.tooManyRequests');
        return fail('emailChange.errors.failed');
      }
    } catch {
      return fail('emailChange.errors.failed');
    }
    setBusy(false);
    setNext(email);
    setOldCode('');
    setNewCode('');
    setOldDone(false);
    setStep('codes');
  };

  const finish = async () => {
    if (busy || !current) return;
    setBusy(true);
    setError(null);
    const check = (email: string, code: string) =>
      verifyEmailChange(config, email, code).catch(() => ({ error: { name: 'TimeoutError' } }));
    const wrong = (failure: ReturnType<typeof verifyFailure>['reason'], key: MessageKey) =>
      fail(
        failure === 'wrong_or_expired_code'
          ? key
          : failure === 'too_many_attempts'
            ? 'auth.otp.tooManyAttempts'
            : 'emailChange.errors.failed',
      );
    if (!oldDone) {
      const first = await check(current, oldCode);
      if (first.error)
        return wrong(verifyFailure(first.error).reason, 'emailChange.errors.oldCode');
      setOldDone(true);
    }
    const second = await check(next, newCode);
    if (second.error)
      return wrong(verifyFailure(second.error).reason, 'emailChange.errors.newCode');
    setBusy(false);
    setCurrent(next);
    setStep('done');
  };

  const codeInput = (
    label: string,
    value: string,
    set: (code: string) => void,
    testId: string,
    done = false,
  ) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={value}
        disabled={done}
        onChange={(e) => set(sanitiseCode(e.target.value))}
        data-testid={testId}
      />
    </label>
  );
  const cancel = (
    // Not while a step is under way: its answer would land after the reset.
    <Button variant="secondary" onClick={reset} disabled={busy}>
      {t('emailChange.cancel')}
    </Button>
  );

  return (
    <section className="panel stack" data-testid="email-change" aria-labelledby="email-title">
      <h2 id="email-title">{t('emailChange.title')}</h2>
      {step === 'done' && current ? (
        <Notice tone="info">{t('emailChange.done', { email: current })}</Notice>
      ) : current ? (
        <p className="muted" data-testid="email-current">
          {t('emailChange.current', { email: current })}
        </p>
      ) : null}
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {(step === 'idle' || step === 'done') && current ? (
        <Button
          variant="secondary"
          onClick={() => {
            reset();
            setStep('new');
          }}
          testId="email-change-start"
        >
          {t('emailChange.start')}
        </Button>
      ) : null}
      {step === 'new' ? (
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label className="field">
            <span>{t('emailChange.newLabel')}</span>
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={typed}
              onChange={(e) => {
                setError(null);
                setTyped(e.target.value);
              }}
              data-testid="email-change-new"
            />
          </label>
          <p className="muted">{t('emailChange.newBody')}</p>
          <div className="actions">
            <Button type="submit" busy={busy} disabled={!typed.trim()} testId="email-change-send">
              {t('emailChange.send')}
            </Button>
            {cancel}
          </div>
        </form>
      ) : null}
      {step === 'codes' && current ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void finish();
          }}
        >
          {codeInput(
            t('emailChange.codeFor', { email: current }),
            oldCode,
            setOldCode,
            'email-change-old-code',
            oldDone,
          )}
          {codeInput(
            t('emailChange.codeFor', { email: next }),
            newCode,
            setNewCode,
            'email-change-new-code',
          )}
          <p className="muted">{t('auth.otp.checkSpam')}</p>
          <div className="actions">
            <Button
              type="submit"
              busy={busy}
              disabled={oldCode.length !== 6 || newCode.length !== 6}
              testId="email-change-finish"
            >
              {t('emailChange.finish')}
            </Button>
            {cancel}
          </div>
        </form>
      ) : null}
    </section>
  );
}
