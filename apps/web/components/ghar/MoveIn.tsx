'use client';

import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import { MOVE_IN_LIMITS, type Me, type MoveInLog } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  addMoveInPhoto,
  fetchMoveInLog,
  removeMoveInItem,
  signMoveInLog,
  startMoveInLog,
  type StayResult,
} from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';
import { GharPage, TextField, useConfirm, useOnOpen, useStayFor } from './pieces';

export function MoveInScreen() {
  return <MemberShell>{(me) => <MoveIn me={me} />}</MemberShell>;
}

const ERRORS: Record<string, MessageKey> = {
  'move_in.locked': 'moveIn.errorLocked',
  'move_in.not_active': 'moveIn.notActive',
  'validation.failed': 'moveIn.errorPhoto',
  upload: 'moveIn.errorPhoto',
  // A photo processed in the background that was not added (docs/05 §8.17).
  'photo.explicit_content': 'moveIn.errorRefused',
  'photo.log_full': 'moveIn.errorFull',
  'photo.not_allowed': 'moveIn.notActive',
};

/**
 * The move-in log on the website (v1.1; FR-MOVE-01, 02, 04; docs/06 §8.14), as on Android: photos
 * per room or item (the phone's camera opens first where there is one) with an optional note and
 * place; everyone living there signs; then it is locked with a fingerprint (SHA-256). A photo
 * added after someone signed clears the signatures. "Export as PDF" opens a printable page.
 */
function MoveIn({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable } = useStayFor(me.id);
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const [room, setRoom] = useState('');
  const [note, setNote] = useState('');
  const [withPlace, setWithPlace] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const { confirm, dialog } = useConfirm();

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return setLog(null);
    const res = await fetchMoveInLog(s.id);
    if (res.ok) setLog(res.data);
    else setError('moveIn.error');
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // One change at a time: a second tap while one is under way is ignored (state updates too late).
  const working = useRef(false);
  const run = async (work: () => Promise<StayResult<MoveInLog>>) => {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setLog(res.data);
        setError(null);
        return true;
      }
      setError(ERRORS[res.code] ?? 'moveIn.error');
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const pick = () => {
    if (working.current) return;
    if (!room.trim()) return setError('moveIn.roomNeeded');
    file.current?.click();
  };
  const add = async (f: File) => {
    if (!log || !stay) return;
    const added = await run(() =>
      addMoveInPhoto(stay.id, log.id, f, { roomLabel: room.trim(), note: note.trim(), withPlace }),
    );
    if (added) setNote('');
  };
  const remove = async (itemId: string) => {
    if (!log) return;
    const yes = await confirm({
      title: t('moveIn.removeTitle'),
      body: t('moveIn.removeBody'),
      confirmLabel: t('moveIn.remove'),
    });
    if (yes) await run(() => removeMoveInItem(log.id, itemId));
  };
  const sign = async () => {
    if (!log) return;
    const yes = await confirm({
      title: t('moveIn.signTitle'),
      body: t('moveIn.signBody'),
      confirmLabel: t('moveIn.sign'),
    });
    if (yes) await run(() => signMoveInLog(log.id));
  };

  const iSigned = !!log?.signatures.some((s) => s.userId === me.id);

  return (
    <GharPage
      title={t('moveIn.title')}
      intro={t('moveIn.intro')}
      failed={unreadable ? () => void load() : undefined}
    >
      {dialog}
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {log === undefined && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {log === null && stay ? (
        <Button
          busy={busy}
          onClick={() => stay && void run(() => startMoveInLog(stay.id))}
          testId="move-in-start"
        >
          {t('moveIn.start')}
        </Button>
      ) : null}
      {log?.lockedAt ? (
        <div className="panel locked" data-testid="move-in-locked">
          <p className="label done">
            <span aria-hidden="true">🔒 </span>
            {t('moveIn.locked', { date: formatDate(log.lockedAt, locale) })}
          </p>
          {log.contentHash ? (
            <p className="muted small mono">
              {t('moveIn.hash', { hash: `${log.contentHash.slice(0, 16)}…` })}
            </p>
          ) : null}
        </div>
      ) : null}
      {log && !log.lockedAt ? (
        <div className="panel stack" data-testid="move-in-add">
          <TextField
            label={t('moveIn.room')}
            value={room}
            onChange={setRoom}
            maxLength={MOVE_IN_LIMITS.roomMaxChars}
            placeholder={t('moveIn.roomPlaceholder')}
            testId="move-in-room"
          />
          <TextField
            label={t('moveIn.note')}
            value={note}
            onChange={setNote}
            maxLength={MOVE_IN_LIMITS.noteMaxChars}
            placeholder={t('moveIn.notePlaceholder')}
            testId="move-in-note"
          />
          <label className="switch-row">
            <span>{t('moveIn.withPlace')}</span>
            <input
              type="checkbox"
              checked={withPlace}
              onChange={(e) => setWithPlace(e.target.checked)}
              data-testid="move-in-with-place"
            />
          </label>
          <input
            ref={file}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void add(f);
            }}
            data-testid="move-in-file"
          />
          <Button busy={busy} onClick={pick} testId="move-in-take">
            {t('moveIn.take')}
          </Button>
        </div>
      ) : null}
      {log && log.items.length === 0 ? <p className="muted">{t('moveIn.none')}</p> : null}
      {log && log.items.length > 0 ? (
        <ul className="move-in-items">
          {log.items.map((item) => (
            <li key={item.id} className="panel" data-testid={`move-in-item-${item.id}`}>
              {item.url ? (
                <img src={item.url} alt={item.roomLabel} className="move-in-photo" />
              ) : (
                <div className="move-in-photo empty" aria-hidden="true" />
              )}
              <p className="label">{item.roomLabel}</p>
              {item.note ? <p>{item.note}</p> : null}
              <p className="muted small">
                {t('moveIn.taken', {
                  date: `${formatDate(item.takenAt, locale)}, ${formatTime(item.takenAt, locale)}`,
                })}
                {item.location ? ` · ${t('moveIn.placeAdded')}` : ''}
              </p>
              {!log.lockedAt && item.addedBy === me.id ? (
                <button
                  type="button"
                  className="link muted"
                  onClick={() => void remove(item.id)}
                  data-testid={`move-in-remove-${item.id}`}
                >
                  {t('moveIn.remove')}
                  <span className="visually-hidden">: {item.roomLabel}</span>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {log && log.items.length > 0 ? (
        <Link
          className="btn btn-secondary"
          href={`/${locale}/ghar/move-in/print`}
          target="_blank"
          data-testid="move-in-export"
        >
          {t('moveIn.pdf.export')}
        </Link>
      ) : null}
      {log && !log.lockedAt && log.items.length > 0 ? (
        <div className="stack">
          {log.waitingFor.length && log.signatures.length ? (
            <p className="muted" data-testid="move-in-waiting">
              {t('moveIn.waiting', { names: log.waitingFor.map((w) => w.displayName).join(', ') })}
            </p>
          ) : null}
          {iSigned ? (
            <p className="label done" data-testid="move-in-signed">
              {t('moveIn.signed')}
            </p>
          ) : (
            <Button
              variant="secondary"
              busy={busy}
              onClick={() => void sign()}
              testId="move-in-sign"
            >
              {t('moveIn.sign')}
            </Button>
          )}
        </div>
      ) : null}
    </GharPage>
  );
}
