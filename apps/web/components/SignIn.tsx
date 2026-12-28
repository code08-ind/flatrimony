'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  bannedAfterGoogle,
  cleanEmail,
  clearsCode,
  codeStillFresh,
  fetchWithTimeout,
  finishGoogle,
  formatCountdown,
  googleEnabled,
  requestErrorKey,
  requestOtp,
  secondsLeft,
  startGoogle,
  verifyErrorKey,
  verifyOtp,
  type RequestOtpResult,
} from '@flatrimony/client';
import { authConfigured, useConfig, useT } from '../lib/client/app-context';
import { getDeviceId, googleTab, storeSession, webAuthClient } from '../lib/client/auth';
import { returnTo } from '../lib/return-to';
import { resetDraft } from '../lib/client/onboarding';
import { forgetStay } from '../lib/client/stay';
import type { MessageKey } from '@flatrimony/i18n';
import { BanAppeal } from './BanAppeal';
import { Button, Frame, LegalConsent, Notice } from './ui';

type Sent = { email: string; sentAt: number };

/**
 * Sign-in (FR-AUTH-01; designs M02/M03 on one page): Google, or an email address and then the
 * 6-digit code sent to it. The address stays in this page's memory only (never in the URL or
 * storage). Coming back from Google lands here too, with a one-time code in the address bar.
 */
export function SignIn({ after }: { after: string }) {
  const { t, locale } = useT();
  const config = useConfig();
  const router = useRouter();
  const [sent, setSent] = useState<Sent | null>(null);
  // Kept after "Wrong email?": the same address again reuses its code while it is still fresh.
  const [lastSent, setLastSent] = useState<Sent | null>(null);
  /** The address a ban stands on, while its appeal is open. */
  const [appealing, setAppealing] = useState<string | null>(null);
  const auth = webAuthClient(config);
  const deps = {
    auth,
    fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) =>
      fetchWithTimeout(url, init),
    apiUrl: config.apiUrl,
    deviceId: '',
    appVersion: config.appVersion,
    platform: 'web' as const,
  };
  const request = (email: string) =>
    requestOtp({ ...deps, deviceId: getDeviceId() }, email, { language: locale });
  const signedIn = (to: string) => {
    resetDraft(); // a new session starts with no one else's unsaved answers
    forgetStay(); // nor anyone else's stay (the Ghar link)
    router.replace(to);
  };

  const [google, setGoogle] = useState<GoogleState>({ kind: 'idle' });
  const cameBack = useRef(false);
  useEffect(() => {
    if (cameBack.current) return; // once: the code in the address works once
    cameBack.current = true;
    void (async () => {
      const here = window.location.href;
      const back = finishGoogle(
        googleTab(),
        config,
        (url, init) => fetchWithTimeout(url, init),
        here,
      );
      // The code leaves the address bar (and the history) at once.
      if (/[?&](code|error)=/.test(here))
        window.history.replaceState(null, '', window.location.pathname);
      setGoogle({ kind: 'busy' });
      const result = await back.catch(() => ({ ok: false, reason: 'failed' }) as const);
      if (!result) return setGoogle({ kind: 'idle' });
      if (!result.ok)
        return setGoogle(
          result.reason === 'cancelled'
            ? { kind: 'idle' }
            : {
                kind: 'error',
                key: result.reason === 'network' ? 'auth.errors.network' : 'auth.google.failed',
              },
        );
      const { email } = result.session;
      if (await bannedAfterGoogle({ ...deps, deviceId: getDeviceId() }, email))
        return setGoogle({ kind: 'banned', email });
      if (!(await storeSession(result.session).catch(() => false)))
        return setGoogle({ kind: 'error', key: 'auth.errors.unavailable' });
      signedIn(returnTo(result.after) ?? after);
    })();
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rateMessage = (r: Extract<RequestOtpResult, { ok: false }>) =>
    r.reason === 'rate_limited'
      ? t('auth.errors.rateLimited', { minutes: Math.ceil(r.retryAfterSeconds / 60) })
      : t(requestErrorKey(r.reason));

  if (appealing)
    return (
      <Frame>
        <BanAppeal email={appealing} onBack={() => setAppealing(null)} />
      </Frame>
    );
  return sent ? (
    <CodeStep
      sent={sent}
      onChangeEmail={() => {
        setLastSent(sent);
        setSent(null);
      }}
      resend={async () => {
        const r = await request(sent.email);
        if (r.ok) setSent({ email: sent.email, sentAt: Date.now() });
        return r.ok ? null : rateMessage(r);
      }}
      verify={(code) => verifyOtp(deps, sent.email, code)}
      onSignedIn={() => signedIn(after)}
    />
  ) : (
    <EmailStep
      configured={authConfigured(config)}
      google={google}
      onGoogle={async () => {
        setGoogle({ kind: 'busy' });
        try {
          const here = `${window.location.origin}${window.location.pathname}`;
          window.location.assign(await startGoogle(googleTab(), config, here, after));
        } catch {
          setGoogle({ kind: 'error', key: 'auth.google.failed' });
        }
      }}
      lastSent={lastSent}
      onSent={setSent}
      onAppeal={setAppealing}
      request={request}
      message={rateMessage}
    />
  );
}

type GoogleState =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; key: MessageKey }
  | { kind: 'banned'; email: string };

function EmailStep({
  configured,
  google,
  onGoogle,
  lastSent,
  onSent,
  onAppeal,
  request,
  message,
}: {
  configured: boolean;
  google: GoogleState;
  onGoogle: () => Promise<void>;
  lastSent: Sent | null;
  onSent: (s: Sent) => void;
  onAppeal: (email: string) => void;
  request: (email: string) => Promise<RequestOtpResult>;
  message: (r: Extract<RequestOtpResult, { ok: false }>) => string;
}) {
  const { t, locale } = useT();
  const config = useConfig();
  // After "Wrong email?" the address is still there to correct, not typed again.
  const [typed, setTyped] = useState(() => lastSent?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bannedEmail, setBannedEmail] = useState<string | null>(null);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [offerGoogle, setOfferGoogle] = useState(false);
  const inFlight = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    if (!configured) return;
    let live = true;
    void googleEnabled(config, (url, init) => fetchWithTimeout(url, init)).then(
      (on) => live && setOfferGoogle(on),
    );
    return () => {
      live = false;
    };
  }, [config, configured]);
  useEffect(() => {
    if (!blockedUntil) return;
    const timer = setTimeout(() => {
      setBlockedUntil(0);
      setError(null);
    }, blockedUntil - Date.now());
    return () => clearTimeout(timer);
  }, [blockedUntil]);

  const email = cleanEmail(typed);
  const leaving = google.kind === 'busy';
  const banned = bannedEmail ?? (google.kind === 'banned' ? google.email : null);
  const problem =
    error ??
    (google.kind === 'error'
      ? t(google.key)
      : google.kind === 'banned'
        ? t('auth.errors.banned')
        : null);

  const send = async () => {
    if (inFlight.current || blockedUntil || leaving) return;
    if (!email) return setError(t('auth.email.invalid'));
    if (!configured) return setError(t('auth.errors.notConfigured'));
    if (lastSent && codeStillFresh(lastSent, email, Date.now())) return onSent(lastSent);
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await request(email);
      if (result.ok) return onSent({ email, sentAt: Date.now() });
      if (result.reason === 'banned') setBannedEmail(email);
      if (result.reason === 'rate_limited')
        setBlockedUntil(Date.now() + result.retryAfterSeconds * 1000);
      setError(message(result));
    } catch {
      setError(t('auth.errors.unavailable'));
    } finally {
      inFlight.current = false;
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
          <h1 ref={heading} tabIndex={-1}>
            {t('auth.email.title')}
          </h1>
          <p className="subtitle">{t('auth.email.subtitle')}</p>
        </header>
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
              if (!blockedUntil) setError(null);
              setBannedEmail(null);
              setTyped(e.target.value);
            }}
          />
        </div>
        {problem ? (
          <>
            <Notice tone="error">{problem}</Notice>
            {banned ? (
              <button
                type="button"
                className="link"
                onClick={() => onAppeal(banned)}
                data-testid="ban-appeal-open"
              >
                {t('banAppeal.open')}
              </button>
            ) : null}
          </>
        ) : (
          <p className="muted">{t('auth.email.digilockerNote')}</p>
        )}
        <Button
          type="submit"
          busy={busy}
          disabled={!typed.trim() || !!blockedUntil || leaving}
          testId="send-code"
        >
          {t('auth.email.sendCode')}
        </Button>
        {offerGoogle ? (
          <>
            <p className="or" aria-hidden="true">
              {t('auth.google.or')}
            </p>
            <Button
              variant="secondary"
              busy={leaving}
              disabled={busy}
              onClick={() => void onGoogle()}
              testId="google"
            >
              {t('auth.google.button')}
            </Button>
          </>
        ) : null}
        <LegalConsent />
      </form>
    </Frame>
  );
}

function CodeStep({
  sent,
  onChangeEmail,
  resend,
  verify,
  onSignedIn,
}: {
  sent: Sent;
  onChangeEmail: () => void;
  resend: () => Promise<string | null>;
  verify: (code: string) => ReturnType<typeof verifyOtp>;
  onSignedIn: () => void;
}) {
  const { t } = useT();
  const [code, setCode] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'error' | 'info';
    text: string;
    retry?: boolean;
  } | null>(null);
  const inFlight = useRef(false);
  const submitted = useRef('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = secondsLeft(sent.sentAt, now);

  const submit = async (value: string) => {
    if (inFlight.current || value.length !== 6 || submitted.current === value) return;
    inFlight.current = true;
    submitted.current = value;
    setBusy(true);
    setMessage(null);
    try {
      const result = await verify(value);
      if (result.ok) return onSignedIn();
      setMessage({
        tone: 'error',
        text: t(verifyErrorKey(result.reason)),
        retry: !clearsCode(result.reason),
      });
      if (clearsCode(result.reason)) {
        setCode('');
        input.current?.focus();
      }
    } finally {
      submitted.current = '';
      inFlight.current = false;
      setBusy(false);
    }
  };

  const again = async () => {
    if (left > 0 || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const error = await resend();
      setMessage(
        error ? { tone: 'error', text: error } : { tone: 'info', text: t('auth.otp.resent') },
      );
      if (!error) setCode('');
    } catch {
      setMessage({ tone: 'error', text: t('auth.errors.unavailable') });
    } finally {
      inFlight.current = false;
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
          <p className="overline">{t('auth.otp.overline')}</p>
          <h1>{t('auth.otp.title')}</h1>
          <p className="subtitle">
            {t('auth.otp.sentTo', { email: sent.email })}{' '}
            <button type="button" className="link" onClick={onChangeEmail}>
              {t('auth.otp.wrongEmail')}
            </button>
          </p>
        </header>
        <div className="field">
          <label htmlFor="otp">{t('auth.otp.codeLabel')}</label>
          <input
            ref={input}
            id="otp"
            name="otp"
            className="otp-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            aria-invalid={(message?.tone === 'error' && !message.retry) || undefined}
            onChange={(e) => {
              const value = e.target.value.replace(/\D/g, '').slice(0, 6);
              setMessage((m) => (m?.tone === 'error' ? null : m));
              setCode(value);
              if (value.length === 6) void submit(value);
            }}
          />
        </div>
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        <p className="muted">
          {left > 0 ? (
            t('auth.otp.resendIn', { time: formatCountdown(left) })
          ) : (
            <button type="button" className="link" disabled={busy} onClick={() => void again()}>
              {t('auth.otp.resend')}
            </button>
          )}
        </p>
        <p className="muted">{t('auth.otp.checkSpam')}</p>
        <Button type="submit" busy={busy} disabled={code.length !== 6} testId="verify">
          {t('auth.otp.verify')}
        </Button>
      </form>
    </Frame>
  );
}
