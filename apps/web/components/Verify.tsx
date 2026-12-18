'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  hasLatinLetter,
  outcomeCopy,
  pollVerification,
  resumeFrom,
  startErrorKey,
  type VerifyOutcome,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  humanText,
  LIMITS,
  PublicConfig,
  StartDigiLockerResponse,
  Verification,
  VerificationList,
  type Me,
} from '@flatrimony/shared';
import { api, NetworkError, problemCode } from '../lib/client/api';
import { useT } from '../lib/client/app-context';
import { useMe } from '../lib/client/me';
import { SelfieCheck } from './SelfieCheck';
import { saveMe } from '../lib/client/onboarding';
import { MemberShell } from './member/MemberShell';
import { Button, Notice } from './ui';

export function VerifyScreen() {
  return <MemberShell>{(me) => <Verify me={me} />}</MemberShell>;
}

const NAME = humanText(LIMITS.displayNameMaxChars);
type Outcome = Exclude<VerifyOutcome, { kind: 'error' }>;
type Phase =
  | { step: 'resuming' }
  | { step: 'gate' }
  | { step: 'starting' }
  | { step: 'waiting'; verificationId: string; redirectUrl: string | null; checking: boolean }
  | { step: 'result'; outcome: Outcome; verificationId: string | null; redirectUrl: string | null };

/**
 * DigiLocker verification on the website (FR-VER-01, 03, 07; docs/06 §8.8), as on Android: the gate
 * says what is kept; "Verify" records consent to the identity verification notice and opens
 * DigiLocker in a new tab. The page asks for the result every 2 s, again when the member comes back
 * to this tab, and picks up the newest attempt when it opens again.
 */
function Verify({ me }: { me: Me }) {
  const { t, locale } = useT();
  const router = useRouter();
  const { etag, refresh, set } = useMe();
  const [phase, setPhase] = useState<Phase>({ step: 'resuming' });
  const [error, setError] = useState<MessageKey | null>(null);
  const [name, setName] = useState(me.displayName);
  const [savingName, setSavingName] = useState(false);
  const live = useRef(true);
  const pollRun = useRef(0);
  const starting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Each new state moves focus to its heading, so screen readers hear it.
  useEffect(() => heading.current?.focus(), [phase.step]);

  const showResult = useCallback(
    (outcome: Outcome, verificationId: string | null, redirectUrl: string | null) => {
      if (outcome.kind === 'verified') void refresh();
      setPhase({ step: 'result', outcome, verificationId, redirectUrl });
    },
    [refresh],
  );

  const wait = useCallback(
    async (verificationId: string, redirectUrl: string | null) => {
      const run = ++pollRun.current;
      setError(null);
      setPhase({ step: 'waiting', verificationId, redirectUrl, checking: true });
      const outcome = await pollVerification(
        async () => {
          const res = await api(`/verifications/${verificationId}`, { locale });
          const parsed = Verification.safeParse(res.body);
          if (res.status !== 200 || !parsed.success) throw new Error('status');
          return parsed.data;
        },
        { stopped: () => !live.current || run !== pollRun.current },
      );
      if (!outcome || run !== pollRun.current || !live.current) return;
      if (outcome.kind === 'error') {
        setError('verification.errors.status');
        setPhase({ step: 'waiting', verificationId, redirectUrl, checking: false });
        return;
      }
      showResult(outcome, verificationId, redirectUrl);
    },
    [locale, showResult],
  );

  // Opened again: pick up the newest attempt instead of starting over.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (me.isIdentityVerified) return showResult({ kind: 'verified' }, null, null);
      try {
        const res = await api('/verifications', { locale });
        const parsed = VerificationList.safeParse(res.body);
        const resume = parsed.success ? resumeFrom(parsed.data.verifications, Date.now()) : null;
        if (cancelled) return;
        if (resume && 'wait' in resume) return void wait(resume.wait, null);
        if (resume) return showResult(resume.outcome, resume.id, null);
      } catch {
        // Offline: the gate, which says so when the member starts.
      }
      if (!cancelled) setPhase({ step: 'gate' });
    })();
    return () => {
      cancelled = true;
    };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back on this tab from DigiLocker: ask again at once.
  const pendingId =
    phase.step === 'waiting' ||
    (phase.step === 'result' && phase.outcome.kind === 'timeout' && phase.verificationId)
      ? phase.verificationId
      : null;
  const pendingUrl = phase.step === 'waiting' || phase.step === 'result' ? phase.redirectUrl : null;
  useEffect(() => {
    if (!pendingId) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void wait(pendingId, pendingUrl);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [pendingId, pendingUrl, wait]);

  /** Opens DigiLocker in a new tab, which must be opened during the click (popup blockers). */
  const openTab = () => {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    return tab;
  };

  const start = async () => {
    if (starting.current) return;
    starting.current = true;
    const tab = openTab();
    setError(null);
    setPhase({ step: 'starting' });
    try {
      const config = await api('/config', { locale });
      const parsed = PublicConfig.safeParse(config.body);
      const version = parsed.success ? parsed.data.legalVersions.identity_verification : undefined;
      if (!version) {
        tab?.close();
        setError('verification.errors.notOpen');
        return setPhase({ step: 'gate' });
      }
      const res = await api('/verifications/digilocker', {
        method: 'POST',
        body: { consentVersion: version },
        locale,
      });
      const started = StartDigiLockerResponse.safeParse(res.body);
      if (res.status !== 201 || !started.success) {
        tab?.close();
        if (res.status === 409) {
          const now = await api<{ isIdentityVerified?: boolean }>('/me', { locale }).catch(
            () => null,
          );
          if (now?.body?.isIdentityVerified) return showResult({ kind: 'verified' }, null, null);
          setError('verification.errors.inProgress');
          return setPhase({ step: 'gate' });
        }
        setError(startErrorKey(res.status, problemCode(res.body)));
        return setPhase({ step: 'gate' });
      }
      const { verificationId, redirectUrl } = started.data;
      if (tab) tab.location.href = redirectUrl;
      if (live.current) void wait(verificationId, redirectUrl);
    } catch (err) {
      tab?.close();
      setError(startErrorKey(err instanceof NetworkError ? 'network' : 500));
      setPhase({ step: 'gate' });
    } finally {
      starting.current = false;
    }
  };

  const trimmed = name.trim();
  const nameUsable =
    NAME.safeParse(name).success && hasLatinLetter(name) && trimmed !== me.displayName;
  /** Name mismatch: fix the display name (FR-VER-03), then verify again. */
  const updateAndRetry = async () => {
    if (!nameUsable || savingName) return;
    setError(null);
    setSavingName(true);
    const saved = await saveMe('/me', 'PATCH', { displayName: trimmed }, locale, etag);
    setSavingName(false);
    if (!saved.ok) {
      if (saved.status === 412) void refresh();
      return setError(saved.error);
    }
    set(saved.me, saved.etag);
    await start();
  };

  const back = `/${locale}/home`;
  const consentLine = <p className="muted small center">{t('verification.gate.consent')}</p>;

  if (phase.step === 'resuming')
    return (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );

  if (phase.step === 'result') {
    const copy = outcomeCopy(phase.outcome);
    const verified = phase.outcome.kind === 'verified';
    const startsAgain =
      copy.action === 'retry' || copy.action === 'edit_name' || copy.action === 'check';
    return (
      <div className="stack verify">
        <span className={verified ? 'hero-icon hero-ok' : 'hero-icon hero-warn'} aria-hidden="true">
          {verified ? '✓' : '!'}
        </span>
        <h1 ref={heading} tabIndex={-1} className="center">
          {t(copy.title)}
        </h1>
        <p className="muted center">{t(copy.body)}</p>
        {verified ? (
          <div className="panel" data-testid="verify-confirmed">
            <p className="label">{t('verification.verified.tag')}</p>
            <dl className="facts">
              {me.age ? (
                <div className="fact">
                  <dt className="muted">{t('verification.verified.age')}</dt>
                  <dd>{t('verification.verified.ageValue', { age: me.age })}</dd>
                </div>
              ) : null}
              <div className="fact">
                <dt className="muted">{t('verification.verified.identity')}</dt>
                <dd>{t('verification.verified.confirmed')}</dd>
              </div>
            </dl>
          </div>
        ) : null}
        {verified ? <SelfieCheck me={me} /> : null}
        {copy.action === 'edit_name' ? (
          <label className="field">
            <span>{t('verification.failed.nameMismatch.label')}</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="given-name"
              maxLength={LIMITS.displayNameMaxChars}
              data-testid="verify-name"
            />
          </label>
        ) : null}
        {error ? <Notice tone="error">{t(error)}</Notice> : null}
        {copy.action === 'edit_name' && !nameUsable ? (
          <Notice tone="info">
            {t(
              trimmed && !hasLatinLetter(name)
                ? 'verification.failed.nameMismatch.latinOnly'
                : 'verification.failed.nameMismatch.unchanged',
            )}
          </Notice>
        ) : null}
        {startsAgain ? consentLine : null}
        {copy.action === 'done' ? (
          <>
            <Button
              onClick={() => router.push(`/${locale}/rishtas`)}
              testId="verify-start-chatting"
            >
              {t('verification.verified.startChatting')}
            </Button>
            <Button variant="secondary" onClick={() => router.push(back)} testId="verify-done">
              {t('verification.done')}
            </Button>
          </>
        ) : copy.action === 'edit_name' ? (
          <Button
            busy={savingName}
            disabled={!nameUsable}
            onClick={() => void updateAndRetry()}
            testId="verify-update-name"
          >
            {t('verification.failed.nameMismatch.retry')}
          </Button>
        ) : copy.action === 'retry' ? (
          <Button onClick={() => void start()} testId="verify-retry">
            {t('verification.tryAgain')}
          </Button>
        ) : copy.action === 'check' ? (
          <>
            {phase.verificationId ? (
              <Button
                onClick={() => void wait(phase.verificationId!, phase.redirectUrl)}
                testId="verify-check"
              >
                {t('verification.timeout.check')}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => void start()} testId="verify-restart">
              {t('verification.timeout.restart')}
            </Button>
          </>
        ) : null}
        {!verified ? (
          <Link className="btn btn-text" href={back}>
            {t(copy.action === 'none' ? 'verification.close' : 'verification.gate.notNow')}
          </Link>
        ) : null}
      </div>
    );
  }

  if (phase.step === 'waiting')
    return (
      <div className="stack verify" aria-busy={phase.checking}>
        <h1 ref={heading} tabIndex={-1} className="center" data-testid="verify-checking">
          {t('verification.checking.title')}
        </h1>
        <p className="muted center">{t('verification.waiting.body')}</p>
        <p className="muted center small">{t('verification.checking.body')}</p>
        {error ? <Notice tone="error">{t(error)}</Notice> : null}
        <Button
          busy={phase.checking}
          onClick={() => void wait(phase.verificationId, phase.redirectUrl)}
          testId="verify-check"
        >
          {t('verification.timeout.check')}
        </Button>
        {phase.redirectUrl ? (
          <a
            className="btn btn-secondary"
            href={phase.redirectUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="verify-open"
          >
            {t('verification.waiting.open')}
          </a>
        ) : (
          <Button variant="secondary" onClick={() => void start()} testId="verify-restart">
            {t('verification.timeout.restart')}
          </Button>
        )}
      </div>
    );

  const rows = [
    ['verification.gate.minute', 'verification.gate.minuteSub'],
    ['verification.gate.privacy', 'verification.gate.privacySub'],
    ['verification.gate.badge', 'verification.gate.badgeSub'],
  ] as const;
  return (
    <div className="stack verify">
      <header className="step-header">
        <p className="overline">{t('verification.gate.overline')}</p>
        <h1 ref={heading} tabIndex={-1}>
          {t('verification.gate.title')}
        </h1>
        <p className="subtitle">{t('verification.gate.body')}</p>
      </header>
      <ul className="panel gate-rows">
        {rows.map(([title, sub]) => (
          <li key={title}>
            <strong>{t(title)}</strong>
            <span className="muted small">{t(sub)}</span>
          </li>
        ))}
      </ul>
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {consentLine}
      <Button busy={phase.step === 'starting'} onClick={() => void start()} testId="verify-start">
        {t('verification.gate.start')}
      </Button>
      <Link className="btn btn-text" href={back}>
        {t('verification.gate.notNow')}
      </Link>
    </div>
  );
}
