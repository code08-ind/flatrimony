'use client';

import { useEffect, useState } from 'react';
import {
  displayE164,
  fetchWithTimeout,
  isValidMobile,
  requestErrorKey,
  requestOtp,
  sanitiseNational,
  toE164,
  verifyErrorKey,
  verifyOtp,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { api, problemCode } from '../lib/client/api';
import { useConfig, useT } from '../lib/client/app-context';
import { getDeviceId, verifyPhoneChange, webAuthClient } from '../lib/client/auth';
import { Button, Notice } from './ui';

type Step = 'idle' | 'old' | 'oldCode' | 'new' | 'newCode' | 'done';

/**
 * Change the phone number on the website (FR-AUTH-03; docs/05 §2), as on Android: a code on BOTH
 * numbers. The current number first (a fresh sign-in; the API then grants the change for the new
 * number for 10 minutes), then Supabase Auth texts the new number (asked by this site's server,
 * which holds the session: /api/phone) and the browser checks that code with Supabase. The Send
 * SMS hook refuses a code to a new number without the grant, so the first step cannot be skipped.
 * Numbers stay in this page's memory only.
 */
export function ChangePhone() {
  const { t } = useT();
  const config = useConfig();
  const [phone, setPhone] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('idle');
  const [code, setCode] = useState('');
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const auth = webAuthClient(config, undefined, { createUser: false });

  useEffect(() => {
    void fetchWithTimeout('/api/phone', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ phone: string | null }>) : null))
      .then((b) => setPhone(b?.phone ?? null))
      .catch(() => setPhone(null));
  }, []);

  const reset = () => {
    setStep('idle');
    setCode('');
    setDigits('');
    setError(null);
  };
  const fail = (key: MessageKey) => {
    setBusy(false);
    setError(key);
  };

  /** Step 1: a code to the current number (a fresh sign-in). */
  const sendOld = async () => {
    if (!phone || busy) return;
    setBusy(true);
    setError(null);
    const r = await requestOtp(
      {
        auth,
        fetch: (url, init) => fetchWithTimeout(url, init),
        apiUrl: config.apiUrl,
        deviceId: getDeviceId(),
        appVersion: config.appVersion,
        platform: 'web',
      },
      phone,
    );
    if (!r.ok)
      return fail(
        r.reason === 'rate_limited' ? 'auth.errors.tooManyRequests' : requestErrorKey(r.reason),
      );
    setBusy(false);
    setCode('');
    setStep('oldCode');
  };

  const confirmOld = async () => {
    if (!phone || busy) return;
    setBusy(true);
    setError(null);
    const v = await verifyOtp({ auth }, phone, code.trim());
    if (!v.ok) return fail(verifyErrorKey(v.reason));
    setBusy(false);
    setCode('');
    setStep('new');
  };

  /** Step 2: the API grants the change, then Supabase Auth texts the new number. */
  const sendNew = async () => {
    if (busy) return;
    if (!isValidMobile(digits)) return setError('phoneChange.errors.invalid');
    const newPhone = toE164(digits);
    setBusy(true);
    setError(null);
    try {
      const res = await api('/me/phone-change', { method: 'POST', body: { newPhone } });
      if (res.status !== 204) {
        const c = problemCode(res.body);
        if (c === 'auth.phone_same') return fail('phoneChange.errors.same');
        if (c === 'auth.recent_login_required') {
          setStep('old');
          return fail('phoneChange.errors.expired');
        }
        return fail('phoneChange.errors.failed');
      }
      const sent = await fetchWithTimeout('/api/phone', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ phone: newPhone }),
      });
      if (!sent.ok) {
        const c = problemCode(await sent.json().catch(() => null));
        if (c === 'auth.phone_in_use') return fail('phoneChange.errors.inUse');
        if (c === 'auth.rate_limited') return fail('auth.errors.tooManyRequests');
        // The session ended, or the grant expired: confirm the current number again.
        if (c === 'auth.required' || c === 'auth.change_not_allowed') {
          setStep('old');
          return fail('phoneChange.errors.expired');
        }
        return fail('phoneChange.errors.failed');
      }
    } catch {
      return fail('phoneChange.errors.failed');
    }
    setBusy(false);
    setCode('');
    setStep('newCode');
  };

  const confirmNew = async () => {
    if (busy) return;
    const newPhone = toE164(digits);
    if (!/^\d{6}$/.test(code.trim())) return setError(verifyErrorKey('wrong_or_expired_code'));
    setBusy(true);
    setError(null);
    const { error: authError } = await verifyPhoneChange(config, newPhone, code.trim()).catch(
      () => ({ error: { status: 0 } }),
    );
    if (authError)
      return fail(
        verifyErrorKey(authError.status === 429 ? 'too_many_attempts' : 'wrong_or_expired_code'),
      );
    setBusy(false);
    setPhone(newPhone);
    setCode('');
    setStep('done');
  };

  const codeInput = (testId: string) => (
    <label className="field">
      <span className="visually-hidden">{t('phoneChange.code')}</span>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        placeholder={t('phoneChange.code')}
        data-testid={testId}
      />
    </label>
  );
  const cancel = (
    // Not while a step is under way: its answer would land after the reset.
    <Button variant="secondary" onClick={reset} disabled={busy}>
      {t('phoneChange.cancel')}
    </Button>
  );

  return (
    <section className="panel stack" data-testid="phone-change" aria-labelledby="phone-title">
      <h2 id="phone-title">{t('phoneChange.title')}</h2>
      {step === 'done' && phone ? (
        <Notice tone="info">{t('phoneChange.done', { phone: displayE164(phone) })}</Notice>
      ) : phone ? (
        <p className="muted" data-testid="phone-current">
          {t('phoneChange.current', { phone: displayE164(phone) })}
        </p>
      ) : null}
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {(step === 'idle' || step === 'done') && phone ? (
        <Button
          variant="secondary"
          onClick={() => {
            setError(null);
            setStep('old');
          }}
          testId="phone-change-start"
        >
          {t('phoneChange.start')}
        </Button>
      ) : null}
      {step === 'old' && phone ? (
        <>
          <p className="label">{t('phoneChange.oldTitle')}</p>
          <p className="muted">{t('phoneChange.oldBody', { phone: displayE164(phone) })}</p>
          <div className="actions">
            <Button busy={busy} onClick={() => void sendOld()} testId="phone-change-send-old">
              {t('phoneChange.send')}
            </Button>
            {cancel}
          </div>
        </>
      ) : null}
      {step === 'oldCode' && phone ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void confirmOld();
          }}
        >
          <p className="muted">{t('phoneChange.oldBody', { phone: displayE164(phone) })}</p>
          {codeInput('phone-change-old-code')}
          <div className="actions">
            <Button
              type="submit"
              busy={busy}
              disabled={code.length !== 6}
              testId="phone-change-confirm-old"
            >
              {t('phoneChange.confirmOld')}
            </Button>
            {cancel}
          </div>
        </form>
      ) : null}
      {step === 'new' ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void sendNew();
          }}
        >
          <p className="label">{t('phoneChange.newTitle')}</p>
          <p className="muted">{t('phoneChange.newBody')}</p>
          <label className="field">
            <span className="visually-hidden">{t('phoneChange.newLabel')}</span>
            <span className="phone-input">
              <span className="prefix" aria-hidden="true">
                +91
              </span>
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                maxLength={10}
                value={digits}
                onChange={(e) => setDigits(sanitiseNational(e.target.value))}
                placeholder={t('phoneChange.newLabel')}
                data-testid="phone-change-new"
              />
            </span>
          </label>
          <div className="actions">
            <Button
              type="submit"
              busy={busy}
              disabled={digits.length !== 10}
              testId="phone-change-send-new"
            >
              {t('phoneChange.sendNew')}
            </Button>
            {cancel}
          </div>
        </form>
      ) : null}
      {step === 'newCode' ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void confirmNew();
          }}
        >
          <p className="label">
            {t('phoneChange.newCodeTitle', { phone: displayE164(toE164(digits)) })}
          </p>
          {codeInput('phone-change-new-code')}
          <div className="actions">
            <Button
              type="submit"
              busy={busy}
              disabled={code.length !== 6}
              testId="phone-change-finish"
            >
              {t('phoneChange.finish')}
            </Button>
            {cancel}
          </div>
        </form>
      ) : null}
    </section>
  );
}
