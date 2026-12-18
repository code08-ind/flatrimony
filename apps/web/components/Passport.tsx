'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fetchWithTimeout } from '@flatrimony/client';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import { MyPassport, type MyPassportItem } from '@flatrimony/shared';
import { api } from '../lib/client/api';
import { useT } from '../lib/client/app-context';
import { MemberShell } from './member/MemberShell';
import { Button, Notice, RadioChips } from './ui';

export function PassportScreen() {
  return <MemberShell>{() => <Passport />}</MemberShell>;
}

/**
 * Your Flatmate Passport on the website (v1.1; FR-PASS-05, 06; docs/06 §8.12), as on Android: the
 * habits past flatmates confirmed and the references they wrote, as people the member matches with
 * see them. Each can be flagged as unfair or abusive; a moderator reviews it (the admin reports
 * queue).
 */
function Passport() {
  const { t, locale } = useT();
  const [items, setItems] = useState<MyPassportItem[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    void api('/me/passport', { locale })
      .then((res) => {
        const p = MyPassport.safeParse(res.body);
        if (res.status === 200 && p.success) setItems(p.data.items);
        else setError(true);
      })
      .catch(() => setError(true));
  }, [locale]);

  return (
    <div className="stack">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('passport.title')}</h1>
      <p className="muted">{t('passport.intro')}</p>
      {error ? <Notice tone="error">{t('passport.error')}</Notice> : null}
      {items === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {items?.length === 0 ? <p data-testid="passport-empty">{t('passport.empty')}</p> : null}
      {items?.length ? (
        <ul className="plain-list">
          {items.map((item) => (
            <Item
              key={item.id}
              item={item}
              onFlagged={() =>
                setItems(
                  (all) => all?.map((x) => (x.id === item.id ? { ...x, flagged: true } : x)) ?? all,
                )
              }
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Item({ item, onFlagged }: { item: MyPassportItem; onFlagged: () => void }) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<'unfair' | 'abusive'>('unfair');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const res = await api(`/passport/items/${item.id}/flag`, {
        method: 'POST',
        body: { reason, ...(details.trim() ? { details: details.trim() } : {}) },
      });
      const ok = res.status >= 200 && res.status < 300;
      setFailed(!ok);
      if (ok) {
        setOpen(false);
        onFlagged();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="panel" data-testid={`passport-item-${item.id}`}>
      <p>
        {item.kind === 'confirmation'
          ? item.label
            ? t('passport.confirmed', { habit: item.label })
            : null
          : item.body}
      </p>
      <p className="muted small">
        {t('passport.writtenOn', { date: formatDate(`${item.writtenOn}T06:30:00Z`, locale) })}
      </p>
      {item.flagged ? (
        <p className="muted small" data-testid="passport-flagged">
          {t('passport.flagged')}
        </p>
      ) : !open ? (
        <button
          type="button"
          className="link"
          onClick={() => {
            setFailed(false);
            setOpen(true);
          }}
          data-testid="passport-flag"
        >
          {t('passport.flag')}
        </button>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <RadioChips
            legend={t('passport.flag')}
            hideLegend
            options={[
              { value: 'unfair' as const, label: t('passport.reasonUnfair') },
              { value: 'abusive' as const, label: t('passport.reasonAbusive') },
            ]}
            value={reason}
            onChange={setReason}
          />
          <label className="field">
            <span className="visually-hidden">{t('passport.detailsLabel')}</span>
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder={t('passport.detailsLabel')}
              data-testid="passport-flag-details"
            />
          </label>
          {failed ? <Notice tone="error">{t('passport.error')}</Notice> : null}
          <div className="actions">
            <Button type="submit" busy={busy} testId="passport-flag-send">
              {t('passport.send')}
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t('passport.cancel')}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

export function BiodataCardScreen() {
  return <MemberShell>{() => <BiodataCard />}</MemberShell>;
}

/**
 * The shareable Flat Biodata card on the website (FR-BIO-10), as on Android: a preview of the
 * image, then the browser's share sheet where it can share a picture (phones), else a download.
 * The card shows only what other members see; the note under it says so.
 */
function BiodataCard() {
  const { t, locale } = useT();
  const [card, setCard] = useState<{ url: string; blob: Blob } | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);

  useEffect(() => {
    let live = true;
    let url: string | null = null;
    setProblem(null);
    void fetchWithTimeout(
      `/api/v1/me/biodata-card.png?locale=${locale}`,
      { credentials: 'same-origin', cache: 'no-store' },
      30_000,
    )
      .then(async (res) => {
        if (!live) return;
        if (res.status === 409) return setProblem('biodataCard.incomplete');
        if (!res.ok) return setProblem('biodataCard.error');
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        if (live) setCard({ url, blob });
      })
      .catch(() => live && setProblem('biodataCard.error'));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [locale]);

  const file = () =>
    card ? new File([card.blob], 'flat-biodata.png', { type: 'image/png' }) : null;
  const canShare =
    typeof navigator !== 'undefined' &&
    !!card &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file()!] });

  const share = async () => {
    const f = file();
    if (!f) return;
    try {
      await navigator.share({ files: [f], title: t('biodataCard.title') });
    } catch {
      // Closed without sharing: nothing to do.
    }
  };

  return (
    <div className="stack biodata-card">
      <Link className="back-link" href={`/${locale}/home`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('biodataCard.previewTitle')}</h1>
      {problem ? <Notice tone="error">{t(problem)}</Notice> : null}
      {card ? (
        <img
          src={card.url}
          alt={t('biodataCard.previewTitle')}
          className="card-preview"
          data-testid="biodata-card-image"
        />
      ) : !problem ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      <p className="muted small">{t('biodataCard.previewNote')}</p>
      {problem === 'biodataCard.incomplete' ? (
        <Link
          className="btn btn-secondary"
          href={`/${locale}/profile/biodata`}
          data-testid="biodata-card-finish"
        >
          {t('profile.tiles.biodata')}
        </Link>
      ) : card ? (
        <div className="actions">
          {canShare ? (
            <Button onClick={() => void share()} testId="biodata-card-share">
              {t('biodataCard.shareButton')}
            </Button>
          ) : null}
          <a
            className={canShare ? 'btn btn-secondary' : 'btn btn-primary'}
            href={card.url}
            download="flat-biodata.png"
            data-testid="biodata-card-download"
          >
            {t('biodataCard.saveButton')}
          </a>
        </div>
      ) : null}
    </div>
  );
}
