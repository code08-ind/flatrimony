'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { pollVerification, selfieOutcomeKey, selfieStartErrorKey } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  PublicConfig,
  StartDigiLockerResponse,
  Verification,
  VerificationList,
  type Me,
} from '@flatrimony/shared';
import { api, problemCode } from '../lib/client/api';
import { useT } from '../lib/client/app-context';
import { useMe } from '../lib/client/me';
import { Button, Notice } from './ui';

/**
 * The selfie liveness check on the website (FR-VER-04, P1), after DigiLocker: the provider's page
 * opens in a new tab (opened during the click, for popup blockers); this card asks for the result
 * every 2 s and again when the member comes back to the tab. A pass shows the "Selfie checked"
 * badge. No vendor is chosen, so it is hidden at launch; locally a test page stands in for one.
 */
export function SelfieCheck({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { refresh } = useMe();
  const checked = me.badges.some((b) => b.type === 'selfie_verified');
  const [pending, setPending] = useState<{ id: string; url: string | null } | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);
  const [offered, setOffered] = useState(false);
  const run = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const wait = useCallback(
    async (id: string, url: string | null) => {
      const mine = ++run.current;
      setPending({ id, url });
      const outcome = await pollVerification(
        async () => {
          const res = await api(`/verifications/${id}`, { locale });
          const parsed = Verification.safeParse(res.body);
          if (res.status !== 200 || !parsed.success) throw new Error('status');
          return parsed.data;
        },
        { stopped: () => !live.current || mine !== run.current },
      );
      if (!outcome || mine !== run.current || !live.current) return;
      const key = selfieOutcomeKey(outcome);
      if (!key) return; // still with the provider: the next visit to this tab asks again
      setPending(null);
      setMessage({ tone: outcome.kind === 'verified' ? 'info' : 'error', key });
      if (outcome.kind === 'verified') void refresh();
    },
    [locale, refresh],
  );

  // Offered only when the API has a provider for it; otherwise this card is not shown.
  useEffect(() => {
    if (checked) return;
    void api('/config', { locale })
      .then((res) => {
        const config = PublicConfig.safeParse(res.body);
        if (live.current) setOffered(config.success && config.data.features.selfieCheck);
      })
      .catch(() => undefined);
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Opened again: pick up a selfie check still with the provider.
  useEffect(() => {
    if (checked) return;
    void api('/verifications', { locale })
      .then((res) => {
        const parsed = VerificationList.safeParse(res.body);
        const open = parsed.success
          ? parsed.data.verifications.find((v) => v.type === 'selfie' && v.status === 'pending')
          : undefined;
        if (open) void wait(open.id, null);
      })
      .catch(() => undefined);
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back on this tab from the provider: ask again at once.
  useEffect(() => {
    if (!pending) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void wait(pending.id, pending.url);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [pending, wait]);

  const start = async () => {
    if (busy) return;
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    setBusy(true);
    setMessage(null);
    try {
      const config = PublicConfig.safeParse((await api('/config', { locale })).body);
      const version = config.success ? config.data.legalVersions.identity_verification : undefined;
      if (!version) {
        tab?.close();
        return setMessage({ tone: 'error', key: 'verification.errors.notOpen' });
      }
      const res = await api('/verifications/selfie', {
        method: 'POST',
        body: { consentVersion: version },
        locale,
      });
      const started = StartDigiLockerResponse.safeParse(res.body);
      if (res.status !== 201 || !started.success) {
        tab?.close();
        return setMessage({
          tone: 'error',
          key: selfieStartErrorKey(res.status, problemCode(res.body)),
        });
      }
      if (tab) tab.location.href = started.data.redirectUrl;
      else window.open(started.data.redirectUrl, '_blank', 'noopener');
      void wait(started.data.verificationId, started.data.redirectUrl);
    } catch {
      tab?.close();
      setMessage({ tone: 'error', key: 'verification.errors.network' });
    } finally {
      setBusy(false);
    }
  };

  if (!checked && !offered) return null;
  return (
    <section className="panel stack" data-testid="selfie-check" aria-labelledby="selfie-title">
      <h2 id="selfie-title" className="h3">
        {t('verification.selfie.title')}
      </h2>
      {checked ? (
        <p className="label" data-testid="selfie-checked">
          <span aria-hidden="true">✓ </span>
          {t('verification.selfie.badge')}
        </p>
      ) : (
        <>
          <p className="muted">{t('verification.selfie.body')}</p>
          {message ? <Notice tone={message.tone}>{t(message.key)}</Notice> : null}
          {pending ? (
            <p className="muted" role="status" data-testid="selfie-waiting">
              {t('verification.selfie.waiting')}
            </p>
          ) : null}
          {pending?.url ? (
            <a
              className="btn btn-secondary"
              href={pending.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('verification.selfie.start')}
            </a>
          ) : (
            <Button busy={busy} onClick={() => void start()} testId="selfie-start">
              {message?.tone === 'error'
                ? t('verification.selfie.tryAgain')
                : t('verification.selfie.start')}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
