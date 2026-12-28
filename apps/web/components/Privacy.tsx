'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import {
  BlockList,
  ConsentsResponse,
  DataExportList,
  MyReportList,
  reportProgress,
  type BlockedMember,
  type DataExport,
  type MyReport,
} from '@flatrimony/shared';
import { api } from '../lib/client/api';
import { useT } from '../lib/client/app-context';
import { ChangeEmail } from './ChangeEmail';
import { ConfirmDialog } from './listing/pieces';
import { MemberShell } from './member/MemberShell';
import { Button, Notice } from './ui';

const OPTIONAL = ['marketing', 'analytics'] as const;

export function PrivacyScreen() {
  return <MemberShell>{() => <Privacy />}</MemberShell>;
}

/**
 * Your data and account on the website (T6.5; FR-PRIV-01..03), as on Android: download a copy of
 * your data (ready within 7 days, links for 24 hours), the optional permissions, and deleting the
 * account (the website's own page, which confirms with a code to the member's email), and changing
 * the email address (a code to both addresses).
 */
function Privacy() {
  const { t, locale } = useT();
  const [exports, setExports] = useState<DataExport[] | null>(null);
  const [consents, setConsents] = useState<ConsentsResponse | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, c] = await Promise.all([api('/me/data-exports'), api('/me/consents')]);
      const pe = DataExportList.safeParse(e.body);
      const pc = ConsentsResponse.safeParse(c.body);
      if (e.status === 200 && pe.success) setExports(pe.data.data);
      if (c.status === 200 && pc.success) setConsents(pc.data);
      if (!(e.status === 200 && pe.success) || !(c.status === 200 && pc.success))
        setNotice({ tone: 'error', key: 'privacy.export.error' });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.export.error' });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const requestExport = async () => {
    setBusy(true);
    try {
      const res = await api('/me/data-export', { method: 'POST' });
      if (res.status === 202) {
        setNotice(null);
        await load();
      } else
        setNotice({
          tone: 'error',
          key: res.status === 429 ? 'privacy.export.tooMany' : 'privacy.export.error',
        });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.export.error' });
    } finally {
      setBusy(false);
    }
  };

  const granted = (p: (typeof OPTIONAL)[number]) =>
    !!consents?.consents.find((c) => c.purpose === p && !c.withdrawnAt);
  const toggleConsent = async (p: (typeof OPTIONAL)[number], on: boolean) => {
    try {
      const res = on
        ? await api('/me/consents', {
            method: 'POST',
            body: { purpose: p, version: consents?.currentVersions[p] },
          })
        : await api(`/me/consents/${p}`, { method: 'DELETE' });
      if (res.status >= 300) setNotice({ tone: 'error', key: 'privacy.consents.error' });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.consents.error' });
    }
    await load();
  };

  const latest = exports?.[0];
  const offered = consents ? OPTIONAL.filter((p) => consents.currentVersions[p]) : [];

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('privacy.title')}</h1>
      {notice ? <Notice tone={notice.tone}>{t(notice.key)}</Notice> : null}

      <section className="panel" data-testid="privacy-export" aria-labelledby="export-title">
        <h2 id="export-title">{t('privacy.export.title')}</h2>
        <p className="muted">{t('privacy.export.body')}</p>
        {latest?.status === 'pending' ? <p>{t('privacy.export.pending')}</p> : null}
        {latest?.status === 'ready' ? (
          <>
            <p className="label">
              {t('privacy.export.ready', { date: formatDate(latest.expiresAt!, locale) })}
            </p>
            <ul className="links">
              {latest.files.map((f, i) => (
                <li key={f.url}>
                  <a
                    href={f.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`export-file-${i}`}
                  >
                    {f.kind === 'data'
                      ? t('privacy.export.data')
                      : t('privacy.export.photo', {
                          n: latest.files.slice(0, i + 1).filter((x) => x.kind === 'photo').length,
                        })}
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {latest?.status === 'expired' ? (
          <p className="muted">{t('privacy.export.expired')}</p>
        ) : null}
        {latest?.status === 'failed' ? <p className="muted">{t('privacy.export.failed')}</p> : null}
        {latest?.status !== 'pending' ? (
          <Button
            variant="secondary"
            busy={busy}
            onClick={() => void requestExport()}
            testId="export-request"
          >
            {t('privacy.export.request')}
          </Button>
        ) : null}
      </section>

      {offered.length ? (
        <fieldset className="panel switches">
          <legend className="h3">{t('privacy.consents.title')}</legend>
          {offered.map((p) => (
            <label key={p} className="check switch-row">
              <span>{t(`privacy.consents.${p}`)}</span>
              <input
                type="checkbox"
                role="switch"
                checked={granted(p)}
                onChange={(e) => void toggleConsent(p, e.target.checked)}
                data-testid={`consent-${p}`}
              />
            </label>
          ))}
        </fieldset>
      ) : null}

      <ChangeEmail />

      <section className="panel" aria-labelledby="delete-title">
        <h2 id="delete-title">{t('privacy.delete.title')}</h2>
        <p className="muted">{t('privacy.delete.body')}</p>
        <Link
          className="btn btn-secondary"
          href={`/${locale}/delete-account`}
          data-testid="delete-start"
        >
          {t('privacy.delete.start')}
        </Link>
      </section>
    </div>
  );
}

export function BlockedScreen() {
  return <MemberShell>{() => <Blocked />}</MemberShell>;
}

/** Blocked members (FR-CHAT-06), as on Android: who, since when, and unblocking after asking. */
function Blocked() {
  const { t, locale } = useT();
  const [list, setList] = useState<BlockedMember[] | null>(null);
  const [error, setError] = useState(false);
  const [asking, setAsking] = useState<BlockedMember | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api('/me/blocks');
      const parsed = BlockList.safeParse(res.body);
      if (res.status !== 200 || !parsed.success) throw new Error('blocks');
      setError(false);
      setList(parsed.data.data);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const unblock = async (m: BlockedMember) => {
    setAsking(null);
    try {
      const res = await api(`/blocks/${m.userId}`, { method: 'DELETE' });
      if (res.status >= 300) throw new Error('unblock');
      setList((l) => (l ?? []).filter((x) => x.userId !== m.userId));
    } catch {
      setError(true);
    }
  };

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('moderation.blocked.title')}</h1>
      {error ? (
        <>
          <Notice tone="error">{t('moderation.error')}</Notice>
          <Button variant="secondary" onClick={() => void load()} testId="blocked-retry">
            {t('state.retry')}
          </Button>
        </>
      ) : null}
      {list === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {!error && list?.length === 0 ? (
        <p className="muted">{t('moderation.blocked.empty')}</p>
      ) : null}
      <ul className="rows" data-testid="blocked-list">
        {list?.map((m) => (
          <li key={m.userId} className="row">
            <span className="row-text">
              <strong>{m.displayName}</strong>
              <span className="muted small">
                {t('moderation.blocked.since', { date: formatDate(m.blockedAt, locale) })}
              </span>
            </span>
            <button
              type="button"
              className="share-chip"
              onClick={() => setAsking(m)}
              data-testid={`unblock-${m.userId}`}
            >
              {t('moderation.blocked.unblockConfirm')}
              <span className="visually-hidden"> {m.displayName}</span>
            </button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={asking !== null}
        title={t('moderation.blocked.unblockTitle', { name: asking?.displayName ?? '' })}
        body={t('moderation.blocked.unblockBody')}
        confirmLabel={t('moderation.blocked.unblockConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => asking && void unblock(asking)}
        onCancel={() => setAsking(null)}
      />
    </div>
  );
}

export function ReportsScreen() {
  return <MemberShell>{() => <Reports />}</MemberShell>;
}

/**
 * The member's own reports (docs/05 §8.13), as on Android: what kind of thing, why, when, and where
 * it stands. Never who, nor what was done to them.
 */
function Reports() {
  const { t, locale } = useT();
  const [list, setList] = useState<MyReport[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api('/me/reports');
      const parsed = MyReportList.safeParse(res.body);
      if (res.status !== 200 || !parsed.success) throw new Error('reports');
      setError(false);
      setList(parsed.data.data);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('moderation.reports.title')}</h1>
      <p className="muted">{t('moderation.reports.intro')}</p>
      {error ? (
        <>
          <Notice tone="error">{t('state.genericError')}</Notice>
          <Button variant="secondary" onClick={() => void load()} testId="reports-retry">
            {t('state.retry')}
          </Button>
        </>
      ) : null}
      {list === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {!error && list?.length === 0 ? (
        <p className="muted">{t('moderation.reports.empty')}</p>
      ) : null}
      {list?.length ? (
        <ul className="rows" data-testid="reports-list">
          {list.map((r) => (
            <li key={r.id} className="row" data-testid={`report-${r.id}`}>
              <span className="row-text">
                <strong>
                  {t(`moderation.reports.target.${r.targetType}`)} ·{' '}
                  {t(`moderation.reasons.${r.reason}`)}
                </strong>
                <span>{t(`moderation.reports.status.${reportProgress(r)}`)}</span>
                <span className="muted small">
                  {t('moderation.reports.sentOn', { date: formatDate(r.createdAt, locale) })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
