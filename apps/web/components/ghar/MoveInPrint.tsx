'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { dayAsDate } from '@flatrimony/client';
import { formatDate, formatTime } from '@flatrimony/i18n';
import type { Me, MoveInLog } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchMoveInLog } from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';
import { useOnOpen, useStayFor } from './pieces';

export function MoveInPrintScreen() {
  return <MemberShell>{(me) => <MoveInPrint me={me} />}</MemberShell>;
}

/**
 * The move-in log as a printable page (FR-MOVE-04, P1), as the Android app's PDF: the stay, whether
 * it is locked and its fingerprint, the signatures, then each photo with its room, note, time,
 * place and SHA-256. The browser's print dialog opens once the photos have loaded ("Save as PDF").
 * No address: the log is about the rooms, and the flat's address stays private.
 */
function MoveInPrint({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay } = useStayFor(me.id);
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const printed = useRef(false);
  const when = (iso: string) => `${formatDate(iso, locale)}, ${formatTime(iso, locale)}`;

  useOnOpen(
    useCallback(() => {
      void (async () => {
        const s = await loadStay();
        if (!s) return setLog(null);
        const res = await fetchMoveInLog(s.id);
        setLog(res.ok ? res.data : null);
      })();
    }, [loadStay]),
  );

  // Print once every photo has loaded (or failed), so the PDF has them.
  useEffect(() => {
    if (!log || printed.current) return;
    const images = [...document.querySelectorAll<HTMLImageElement>('.print-log img')];
    void Promise.all(
      images.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((r) => {
              img.addEventListener('load', () => r(), { once: true });
              img.addEventListener('error', () => r(), { once: true });
            }),
      ),
    ).then(() => {
      printed.current = true;
      window.print();
    });
  }, [log]);

  if (log === undefined)
    return (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  if (!log || !stay) return <Notice tone="error">{t('moveIn.pdf.exportError')}</Notice>;

  return (
    <article className="print-log" data-testid="move-in-print">
      <div className="no-print">
        <Button variant="secondary" onClick={() => window.print()} testId="move-in-print-again">
          {t('moveIn.pdf.export')}
        </Button>
      </div>
      <h1>{t('moveIn.title')}</h1>
      <p>
        {t('moveIn.pdf.stay', {
          names: stay.members.map((m) => m.displayName).join(', '),
          date: formatDate(dayAsDate(stay.startedOn), locale),
        })}
      </p>
      {log.lockedAt ? (
        <>
          <p className="label done">{t('moveIn.pdf.locked', { date: when(log.lockedAt) })}</p>
          <p className="mono small">
            {t('moveIn.pdf.fingerprint')}: {log.contentHash ?? ''}
          </p>
        </>
      ) : (
        <p className="label warn">{t('moveIn.pdf.notLocked')}</p>
      )}
      <h2>{t('moveIn.pdf.signatures')}</h2>
      {log.signatures.length ? (
        <ul>
          {log.signatures.map((s) => (
            <li key={s.userId}>
              {s.displayName} · {when(s.signedAt)}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('moveIn.pdf.noSignatures')}</p>
      )}
      <h2>{t('moveIn.pdf.photos', { count: log.items.length })}</h2>
      {log.items.map((i) => (
        <section key={i.id} className="print-item">
          {i.url ? <img src={i.url} alt={i.roomLabel} /> : null}
          <h3>{i.roomLabel}</h3>
          {i.note ? <p>{i.note}</p> : null}
          <p className="muted small">
            {t('moveIn.pdf.taken', { date: when(i.takenAt) })}
            {i.location
              ? ` · ${t('moveIn.pdf.place', {
                  lat: i.location.lat.toFixed(4),
                  lng: i.location.lng.toFixed(4),
                })}`
              : ''}
          </p>
          <p className="mono small">SHA-256: {i.sha256}</p>
        </section>
      ))}
      <footer className="muted small">
        {t('moveIn.pdf.footer', { date: when(new Date().toISOString()) })}
      </footer>
    </article>
  );
}
