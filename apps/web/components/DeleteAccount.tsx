'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  cleanEmail,
  fetchWithTimeout,
  requestErrorKey,
  requestOtp,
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
  | { kind: 'email' }
  | { kind: 'code'; email: string }
  | { kind: 'confirm'; email: string }
  | { kind: 'done'; purgeAfter: string };

/**
 * Asking for account deletion on the web (FR-PRIV-02; Google Play's data deletion requirement;
 * T7.1). The same rule as in the app: a fresh emailed code, then a confirmation. The code step never
 * creates an account, and answers the same whether or not the address has one. Afterwards this
 * browser is signed out. The address stays in this page's memory only.
 */
export function DeleteAccount() {
  const { t, locale } = useT();
  const config = useConfig();
  const [step, setStep] = useState<Step>({ kind: 'email' });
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
        onCodeTooOld={() => setStep({ kind: 'code', email: step.email })}
      />
    );

  if (step.kind === 'code')
    return (
      <CodeStep
        heading={title('privacy.delete.confirmTitle')}
        email={step.email}
        verify={(code) => verifyOtp({ auth }, step.email, code)}
        onVerified={() => setStep({ kind: 'confirm', email: step.email })}
        onChangeEmail={() => setStep({ kind: 'email' })}
      />
    );

  return (
    <EmailStep
      heading={title('privacy.delete.title')}
      configured={authConfigured(config)}
      request={(email) =>
        requestOtp({ ...deps, deviceId: getDeviceId() }, email, { language: locale })
      }
      onSent={(email) => setStep({ kind: 'code', email })}
    />
  );
}

function EmailStep({
  heading,
  configured,
  request,
  onSent,
}: {
  heading: React.ReactNode;
  configured: boolean;
  request: (email: string) => Promise<RequestOtpResult>;
  onSent: (email: string) => void;
}) {
  const { t, locale } = useT();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (busy) return;
    const email = cleanEmail(typed);
    if (!email) return setError(t('auth.email.invalid'));
    if (!configured) return setError(t('auth.errors.notConfigured'));
    setBusy(true);
    setError(null);
    try {
      const r = await request(email);
      if (r.ok) return onSent(email);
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
          <label htmlFor="email">{t('auth.email.label')}</label>
          <input
            id="email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            placeholder={t('auth.email.placeholder')}
            value={typed}
            onChange={(e) => {
              setError(null);
              setTyped(e.target.value);
            }}
          />
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" busy={busy} disabled={!typed.trim()} testId="delete-send-code">
          {t('privacy.delete.send')}
        </Button>
        <p className="muted">{t('web.deleteAccount.appNote')}</p>
      </form>
    </Frame>
  );
}

function CodeStep({
  heading,
  email,
  verify,
  onVerified,
  onChangeEmail,
}: {
  heading: React.ReactNode;
  email: string;
  verify: (code: string) => ReturnType<typeof verifyOtp>;
  onVerified: () => void;
  onChangeEmail: () => void;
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
            {t('privacy.delete.confirmBody', { email })}{' '}
            <button type="button" className="link" onClick={onChangeEmail}>
              {t('auth.otp.wrongEmail')}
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
