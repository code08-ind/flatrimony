'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  alertOutcome,
  EMERGENCY_TEL,
  isValidMobile,
  joinNames,
  sanitiseNational,
  toE164,
} from '@flatrimony/client';
import { formatTime, type MessageKey } from '@flatrimony/i18n';
import { SAFETY_LIMITS, type TrustedContact } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { addContact, fetchContacts, removeContact, useSafety } from '../../lib/client/safety';
import { ConfirmDialog } from '../listing/pieces';
import { Modal } from '../member/Modal';
import { Button, Notice } from '../ui';

const HOLD_MS = 2_000;

/**
 * SOS by holding for 2 seconds (pointer or Enter/Space held), so it is not sent by accident; the
 * ring fills while held. Letting go early cancels.
 */
export function SosButton({
  onSos,
  size = 96,
  testId,
}: {
  onSos: () => void;
  size?: number;
  testId?: string;
}) {
  const { t } = useT();
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = () => {
    if (timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      onSos();
    }, HOLD_MS);
  };
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button"
      className={holding ? 'sos sos-holding' : 'sos'}
      style={{ width: size, height: size }}
      aria-label={t('safety.sos.hold')}
      aria-describedby="sos-hint"
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={(e) => (e.key === 'Enter' || e.key === ' ') && stop()}
      onContextMenu={(e) => e.preventDefault()}
      data-testid={testId}
    >
      SOS
    </button>
  );
}

/**
 * Around every member page (docs/06 §8.11): while sharing is live, a banner ("Sharing live location
 * · ends 7:45 PM · I'm safe"), who the texts could not reach, the link to send yourself, and the
 * SOS button; after an SOS, the result: who was alerted and a large "Call 112".
 */
export function SafetyFrame({ children }: { children: ReactNode }) {
  const { t, locale } = useT();
  const safety = useSafety();
  const s = safety.session;
  const [copied, setCopied] = useState(false);
  return (
    <>
      {s ? (
        <section
          className="safety-banner"
          aria-label={t('safety.title')}
          data-testid="safety-banner"
        >
          <div className="safety-row">
            <p>{t('safety.share.banner', { time: formatTime(s.expiresAt, locale) })}</p>
            <button
              type="button"
              className="btn btn-secondary safe"
              onClick={() => void safety.end()}
              data-testid="safety-safe"
            >
              {t('safety.share.safe')}
            </button>
          </div>
          <p className="small">{t('web.member.keepOpen')}</p>
          {alertOutcome(s).unreached.map((name) => (
            <p key={name} className="notice notice-error" role="alert">
              {t('safety.share.notReached', { name })}
            </p>
          ))}
          {safety.endFailed ? (
            <p className="notice notice-error" role="alert">
              {t('safety.share.endError')}
            </p>
          ) : null}
          {safety.locationOff ? (
            <p className="notice notice-error" role="alert">
              {t('safety.share.locationOff')}
            </p>
          ) : null}
          {safety.shareUrl ? (
            <button
              type="button"
              className="share-chip"
              onClick={async () => {
                try {
                  if (navigator.share) await navigator.share({ url: safety.shareUrl! });
                  else {
                    await navigator.clipboard.writeText(safety.shareUrl!);
                    setCopied(true);
                  }
                } catch {
                  // Cancelled: nothing to do.
                }
              }}
              data-testid="safety-send-link"
            >
              {copied ? t('chat.share.copied') : t('safety.share.sendLink')}
            </button>
          ) : null}
          {!safety.sosResult && !safety.sosSending ? (
            <div className="safety-sos">
              <SosButton
                onSos={() => void safety.sos(s.meetupId ?? undefined)}
                size={64}
                testId="sos-float"
              />
            </div>
          ) : null}
        </section>
      ) : null}
      {children}
      <SosResult />
    </>
  );
}

function SosResult() {
  const { t, locale } = useT();
  const safety = useSafety();
  const result = safety.sosResult;
  const sent = result?.response ? alertOutcome(result.response.session) : null;
  const names = sent ? [...sent.reached, ...sent.trying] : [];
  const message = !result
    ? safety.sosSending
      ? t('safety.sos.sending')
      : ''
    : !result.response
      ? t('safety.sos.failed')
      : result.response.session.alerts.length === 0
        ? t('safety.sos.noContacts')
        : t('safety.sos.sentTo', { names: joinNames(names, locale) });
  return (
    <Modal
      open={!!result || safety.sosSending}
      onClose={safety.dismissSos}
      labelledBy="sos-title"
      testId="sos-result"
    >
      <div className="dialog-stack center">
        <h2 id="sos-title" className="h3" role="alert">
          {message}
        </h2>
        {sent?.unreached.map((name) => (
          <p key={name}>{t('safety.share.notReached', { name })}</p>
        ))}
        <a className="btn call-112" href={EMERGENCY_TEL} data-testid="sos-call">
          {t('safety.sos.call')}
        </a>
        {result ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={safety.dismissSos}
            data-testid="sos-done"
          >
            {t('safety.sos.done')}
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * Safety (T5.6; FR-SAFE-01, 03): up to 3 trusted contacts (the number shown back by its last 4
 * digits only), and SOS by holding the button, or "Send SOS now" after asking.
 */
export function SafetyPage() {
  const { t, locale } = useT();
  const safety = useSafety();
  const [contacts, setContacts] = useState<TrustedContact[] | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [removing, setRemoving] = useState<TrustedContact | null>(null);
  const [asking, setAsking] = useState(false);

  const load = useCallback(async () => {
    const r = await fetchContacts();
    if (r.ok) setContacts(r.data.data);
    else {
      setContacts((c) => c ?? []);
      setError(r.problem === 'safety.contacts.invalidPhone' ? 'safety.contacts.error' : r.problem);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const full = (contacts?.length ?? 0) >= SAFETY_LIMITS.maxContacts;
  const digits = sanitiseNational(phone);
  const nameProblem = touched && !name.trim();
  const phoneProblem = touched && !isValidMobile(digits);

  const add = async () => {
    setTouched(true);
    if (!name.trim() || !isValidMobile(digits) || busy) return;
    setBusy(true);
    setError(null);
    const r = await addContact(name.trim(), toE164(digits));
    setBusy(false);
    if (!r.ok)
      return setError(r.problem === 'safety.share.error' ? 'safety.contacts.error' : r.problem);
    setContacts((c) => [...(c ?? []), r.data]);
    setName('');
    setPhone('');
    setTouched(false);
  };

  const remove = async (c: TrustedContact) => {
    setRemoving(null);
    const r = await removeContact(c.id);
    if (r.ok) setContacts((list) => (list ?? []).filter((x) => x.id !== c.id));
    else setError('safety.contacts.error');
  };

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('safety.contacts.title')}</h1>
      <p className="muted">{t('safety.contacts.intro')}</p>
      <p className="muted small">{t('safety.contacts.notice')}</p>
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      <ul className="rows" data-testid="trusted-contacts">
        {contacts?.length === 0 ? <li className="muted">{t('safety.contacts.empty')}</li> : null}
        {contacts?.map((c) => (
          <li key={c.id} className="row">
            <span className="row-text">
              <strong>{c.name}</strong>
              <span className="muted small">
                {t('safety.contacts.ending', { last4: c.phoneLast4 })}
              </span>
            </span>
            <button
              type="button"
              className="share-chip"
              onClick={() => setRemoving(c)}
              data-testid={`contact-remove-${c.id}`}
            >
              {t('safety.contacts.remove', { name: c.name })}
            </button>
          </li>
        ))}
      </ul>
      {contacts && !full ? (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <h2 className="h3">{t('safety.contacts.add')}</h2>
          <label className="field">
            <span>{t('safety.contacts.name')}</span>
            <input
              value={name}
              maxLength={60}
              autoComplete="off"
              aria-invalid={nameProblem || undefined}
              onChange={(e) => setName(e.target.value)}
              data-testid="contact-name"
            />
          </label>
          {nameProblem ? (
            <p className="small error-text">{t('safety.contacts.invalidName')}</p>
          ) : null}
          <label className="field">
            <span>{t('safety.contacts.phone')}</span>
            <span className="phone-row">
              <span aria-hidden="true">+91</span>
              <input
                inputMode="tel"
                value={phone}
                maxLength={10}
                autoComplete="off"
                aria-invalid={phoneProblem || undefined}
                onChange={(e) => setPhone(sanitiseNational(e.target.value))}
                data-testid="contact-phone"
              />
            </span>
          </label>
          {phoneProblem ? (
            <p className="small error-text">{t('safety.contacts.invalidPhone')}</p>
          ) : null}
          <Button type="submit" busy={busy} testId="contact-add">
            {t('safety.contacts.save')}
          </Button>
        </form>
      ) : null}
      {full ? <Notice tone="info">{t('safety.contacts.full')}</Notice> : null}

      <section className="panel sos-panel" aria-labelledby="sos-title-page">
        <h2 id="sos-title-page" className="h3">
          SOS
        </h2>
        <p id="sos-hint" className="muted">
          {t('safety.sos.holdHint')}
        </p>
        <SosButton onSos={() => void safety.sos()} testId="sos-hold" />
        <button
          type="button"
          className="btn btn-text danger-text"
          onClick={() => setAsking(true)}
          data-testid="sos-now"
        >
          {t('safety.sos.menu')}
        </button>
        <p className="muted small">{t('safety.emergencyNumber')}</p>
      </section>
      <ConfirmDialog
        open={removing !== null}
        title={t('safety.contacts.remove', { name: removing?.name ?? '' })}
        body={t('safety.contacts.ending', { last4: removing?.phoneLast4 ?? '' })}
        confirmLabel={t('safety.contacts.remove', { name: removing?.name ?? '' })}
        cancelLabel={t('common.cancel')}
        onConfirm={() => removing && void remove(removing)}
        onCancel={() => setRemoving(null)}
      />
      <ConfirmDialog
        open={asking}
        title={t('safety.sos.menu')}
        body={t('safety.sos.holdHint')}
        confirmLabel={t('safety.sos.menu')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setAsking(false);
          void safety.sos();
        }}
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}
