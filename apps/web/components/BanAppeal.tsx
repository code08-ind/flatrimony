'use client';

import { useMemo, useState } from 'react';
import {
  BAN_APPEAL_FAILURE_KEY,
  banAppealClient,
  displayE164,
  fetchWithTimeout,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { BanAppealVerified } from '@flatrimony/shared';
import { useConfig, useT } from '../lib/client/app-context';
import { Button, Notice } from './ui';

type Step =
  | { kind: 'start' }
  | { kind: 'code' }
  | { kind: 'write'; ticket: string }
  | { kind: 'status'; appeal: NonNullable<BanAppealVerified['appeal']> }
  | { kind: 'sent' };

/**
 * Appeal a ban from sign-in, as on Android (docs/07 S5): prove the number is yours with a code to
 * it, then see your appeal's status or write one. Nothing here signs the member in.
 */
export function BanAppeal({ phone, onBack }: { phone: string; onBack: () => void }) {
  const { t, locale } = useT();
  const { apiUrl, appVersion } = useConfig();
  const client = useMemo(
    () =>
      // Straight to the API, like the sign-in code's guard: there is no session to add.
      banAppealClient(async (path, body) => {
        const res = await fetchWithTimeout(`${apiUrl}/v1${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'accept-language': locale,
            'x-app-platform': 'web',
            'x-app-version': appVersion,
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json().catch(() => null) };
      }),
    [apiUrl, appVersion, locale],
  );
  const [step, setStep] = useState<Step>({ kind: 'start' });
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };
  const sendCode = () =>
    run(async () => {
      const r = await client.sendCode(phone);
      if (!r.ok) return setProblem(BAN_APPEAL_FAILURE_KEY[r.failure]);
      setCode('');
      setStep({ kind: 'code' });
    });
  const verify = () =>
    run(async () => {
      if (!/^\d{6}$/.test(code)) return setProblem('banAppeal.codeInvalid');
      const r = await client.verify(phone, code);
      if (!r.ok) return setProblem(BAN_APPEAL_FAILURE_KEY[r.failure]);
      setStep(
        r.data.appeal
          ? { kind: 'status', appeal: r.data.appeal }
          : { kind: 'write', ticket: r.data.ticket },
      );
    });
  const submit = (ticket: string) =>
    run(async () => {
      if (!message.trim()) return setProblem('banAppeal.tooShort');
      const r = await client.appeal(ticket, message.trim());
      if (r.ok) return setStep({ kind: 'sent' });
      if (r.failure === 'expired') setStep({ kind: 'start' });
      setProblem(BAN_APPEAL_FAILURE_KEY[r.failure]);
    });

  return (
    <form
      className="stack"
      noValidate
      data-testid="ban-appeal"
      onSubmit={(e) => {
        e.preventDefault();
        if (step.kind === 'start') void sendCode();
        else if (step.kind === 'code') void verify();
        else if (step.kind === 'write') void submit(step.ticket);
      }}
    >
      <header className="step-header">
        <div className="step-top">
          <button type="button" className="back" onClick={onBack} aria-label={t('common.back')}>
            <span aria-hidden="true">←</span>
          </button>
        </div>
        <h1>{t('banAppeal.title')}</h1>
        {step.kind === 'start' ? (
          <p className="subtitle">{t('banAppeal.intro', { number: displayE164(phone) })}</p>
        ) : null}
      </header>
      {step.kind === 'code' ? (
        <div className="field">
          <label htmlFor="appeal-code">{t('banAppeal.codeLabel')}</label>
          <input
            id="appeal-code"
            className="otp-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
        </div>
      ) : null}
      {step.kind === 'write' ? (
        <div className="field">
          <label htmlFor="appeal-message">{t('banAppeal.message')}</label>
          <textarea
            id="appeal-message"
            rows={5}
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
      ) : null}
      {step.kind === 'status' ? (
        <Notice tone="info">
          {t(
            step.appeal.status === 'open'
              ? 'banAppeal.statusOpen'
              : step.appeal.status === 'actioned'
                ? 'banAppeal.statusLifted'
                : 'banAppeal.statusUpheld',
          )}
        </Notice>
      ) : null}
      {step.kind === 'sent' ? <Notice tone="info">{t('banAppeal.sent')}</Notice> : null}
      {problem ? <Notice tone="error">{t(problem)}</Notice> : null}
      {step.kind === 'start' || step.kind === 'code' || step.kind === 'write' ? (
        <Button type="submit" busy={busy} testId="ban-appeal-next">
          {t(
            step.kind === 'start'
              ? 'banAppeal.sendCode'
              : step.kind === 'code'
                ? 'banAppeal.verify'
                : 'banAppeal.send',
          )}
        </Button>
      ) : null}
      {step.kind === 'code' ? (
        <Button variant="secondary" onClick={() => void sendCode()}>
          {t('banAppeal.newCode')}
        </Button>
      ) : null}
    </form>
  );
}
