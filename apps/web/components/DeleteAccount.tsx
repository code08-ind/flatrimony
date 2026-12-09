'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  displayE164,
  fetchWithTimeout,
  formatNational,
  hasValidStart,
  isValidMobile,
  requestErrorKey,
  requestOtp,
  sanitiseNational,
  toE164,
  verifyErrorKey,
  verifyOtp,
  type RequestOtpResult,
} from '@flatrimony/client';
import { formatDate } from '@flatrimony/i18n';
import { api, NetworkError } from '../lib/client/api';
import { authConfigured, useConfig, useT } from '../lib/client/app-context';
import { getDeviceId, signOut, webAuthClient } from '../lib/client/auth';
import { Button, Frame, Notice } from './ui';

type Step =
  | { kind: 'phone' }
  | { kind: 'code'; phone: string }
  | { kind: 'confirm'; phone: string }
  | { kind: 'done'; purgeAfter: string };

/**
 * Asking for account deletion on the web (FR-PRIV-02; Google Play's data deletion requirement;
 * T7.1). The same rule as in the app: a fresh phone code, then a confirmation. The code step never
 * creates an account, and answers the same whether or not the number has one. Afterwards this
 * browser is signed out. The number stays in this page's memory only.
 */
export function DeleteAccount() {
  const { t, locale } = useT();
  const config = useConfig();
  const [step, setStep] = useState<Step>({ kind: 'phone' });
  const auth = webAuthClient(config, undefined, { createUser: false });
  const deps = {
    auth,
    fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) =>
      fetchWithTimeout(url, init),
    apiUrl: config.apiUrl,
    appVersion: config.appVersion,
    platform: 'web' as const,
  };
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [step.kind]);

  const title = (key: Parameters<typeof t>[0]) => (
    <h1 ref={heading} tabIndex={-1}>
      {t(key)}
    </h1>
  );

  if (step.kind === 'done')
    return (
      <Frame
        actions={
          <Link className="btn btn-primary" href={`/${locale}`}>
            <span>{t('web.deleteAccount.home')}</span>
          </Link>
        }
      >
        <header className="step-header">{title('web.deleteAccount.doneTitle')}</header>
        <p data-testid="deletion-scheduled">
          {t('web.deleteAccount.doneBody', { date: formatDate(step.purgeAfter, locale) })}
        </p>
      </Frame>
    );

  if (step.kind === 'confirm')
    return (
      <Confirm
        heading={title('privacy.delete.title')}
        onDone={(purgeAfter) => setStep({ kind: 'done', purgeAfter })}
        onCodeTooOld={() => setStep({ kind: 'code', phone: step.phone })}
      />
    );

  if (step.kind === 'code')
    return (
      <CodeStep
        heading={title('privacy.delete.confirmTitle')}
        phone={step.phone}
        verify={(code) => verifyOtp({ auth }, step.phone, code)}
        onVerified={() => setStep({ kind: 'confirm', phone: step.phone })}
        onChangeNumber={() => setStep({ kind: 'phone' })}
      />
    );

  return (
    <PhoneStep
      heading={title('privacy.delete.title')}
      configured={authConfigured(config)}
      request={(phone) => requestOtp({ ...deps, deviceId: getDeviceId() }, phone)}
      onSent={(phone) => setStep({ kind: 'code', phone })}
    />
  );
}

function PhoneStep({
  heading,
  configured,
  request,
  onSent,
}: {
  heading: React.ReactNode;
  configured: boolean;
  request: (phone: string) => Promise<RequestOtpResult>;
  onSent: (phone: string) => void;
}) {
  const { t, locale } = useT();
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = isValidMobile(digits);
  const badStart = !hasValidStart(digits);

  const send = async () => {
    if (!valid || busy) return;
    if (!configured) return setError(t('auth.errors.notConfigured'));
    setBusy(true);
    setError(null);
    try {
      const phone = toE164(digits);
      const r = await request(phone);
      if (r.ok) return onSent(phone);
      setError(
        r.reason === 'rate_limited'
          ? t('auth.errors.rateLimited', { minutes: Math.ceil(r.retryAfterSeconds / 60) })
          : t(requestErrorKey(r.reason)),
      );
    } catch {
      setError(t('auth.errors.unavailable'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame>
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <header className="step-header">
          <div className="step-top">
            <Link className="back" href={`/${locale}`} aria-label={t('common.back')}>
              <span aria-hidden="true">←</span>
            </Link>
          </div>
          {heading}
          <p className="subtitle">{t('privacy.delete.body')}</p>
        </header>
        <p>{t('web.deleteAccount.intro')}</p>
        <div className="field">
          <label htmlFor="phone">{t('auth.phone.label')}</label>
          <div className="phone-input">
            <span className="prefix" id="phone-prefix">
              +91
            </span>
            <input
              id="phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="98123 45678"
              value={formatNational(digits)}
              aria-invalid={badStart || undefined}
              aria-describedby={badStart ? 'phone-prefix phone-error' : 'phone-prefix'}
              onChange={(e) => {
                setError(null);
                setDigits(sanitiseNational(e.target.value));
              }}
            />
          </div>
        </div>
        {badStart ? (
          <p id="phone-error" className="notice notice-error" role="alert">
            {t('auth.phone.startDigit')}
          </p>
        ) : error ? (
          <Notice tone="error">{error}</Notice>
        ) : null}
        <Button type="submit" busy={busy} disabled={!valid} testId="delete-send-code">
          {t('privacy.delete.send')}
        </Button>
        <p className="muted">{t('web.deleteAccount.appNote')}</p>
      </form>
    </Frame>
  );
}

function CodeStep({
  heading,
  phone,
  verify,
  onVerified,
  onChangeNumber,
}: {
  heading: React.ReactNode;
  phone: string;
  verify: (code: string) => ReturnType<typeof verifyOtp>;
  onVerified: () => void;
  onChangeNumber: () => void;
}) {
  const { t } = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (value: string) => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const r = await verify(value);
      if (r.ok) return onVerified();
      setError(t(verifyErrorKey(r.reason)));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame>
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit(code);
        }}
      >
        <header className="step-header">
          {heading}
          <p className="subtitle">
            {t('privacy.delete.confirmBody', { phone: displayE164(phone) })}{' '}
            <button type="button" className="link" onClick={onChangeNumber}>
              {t('auth.otp.wrongNumber')}
            </button>
          </p>
        </header>
        <div className="field">
          <label htmlFor="otp">{t('privacy.delete.code')}</label>
          <input
            id="otp"
            name="otp"
            className="otp-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              const value = e.target.value.replace(/\D/g, '').slice(0, 6);
              setError(null);
              setCode(value);
              if (value.length === 6) void submit(value);
            }}
          />
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" busy={busy} disabled={code.length !== 6} testId="delete-verify">
          {t('auth.otp.verify')}
        </Button>
      </form>
    </Frame>
  );
}

function Confirm({
  heading,
  onDone,
  onCodeTooOld,
}: {
  heading: React.ReactNode;
  onDone: (purgeAfter: string) => void;
  onCodeTooOld: () => void;
}) {
  const { t, locale } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ purgeAfter?: string; code?: string }>('/me/deletion', {
        method: 'POST',
        locale,
      });
      if (res.status === 202 && res.body.purgeAfter) {
        await signOut();
        return onDone(res.body.purgeAfter);
      }
      if (res.body.code === 'auth.recent_login_required') return onCodeTooOld();
      if (res.body.code === 'profile.incomplete') {
        await signOut();
        return setError(t('web.deleteAccount.noProfile'));
      }
      setError(t('privacy.delete.error'));
    } catch (err) {
      setError(err instanceof NetworkError ? t('auth.errors.network') : t('privacy.delete.error'));
    } finally {
      setBusy(false);
    }
  };

  const keep = async () => {
    await signOut();
    window.location.assign(`/${locale}`);
  };

  return (
    <Frame
      actions={
        <>
          <Button variant="secondary" onClick={() => void keep()} disabled={busy}>
            {t('privacy.delete.cancel')}
          </Button>
          <Button busy={busy} onClick={() => void remove()} testId="delete-final">
            {t('privacy.delete.final')}
          </Button>
        </>
      }
    >
      <header className="step-header">
        {heading}
        <p className="subtitle">{t('privacy.delete.body')}</p>
      </header>
      {error ? <Notice tone="error">{error}</Notice> : null}
    </Frame>
  );
}
