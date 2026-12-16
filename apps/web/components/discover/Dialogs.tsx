'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatDate, formatINR } from '@flatrimony/i18n';
import type { SwipeTarget } from '@flatrimony/client';
import type { EmptyHint, SwipeResponse } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { Button } from '../ui';

/** A modal dialog (focus stays inside; Escape closes) open while `open` is true. */
function Modal({
  open,
  onClose,
  labelledBy,
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  testId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog dialog-center"
      aria-labelledby={labelledBy}
      data-testid={open ? testId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}

/**
 * "It's a Rishta!" (FR-DISC-06): who, the score and what they share. A member who is not verified
 * yet is asked to verify before saying hi (docs/06 §8.7).
 */
export function MatchDialog({
  card,
  answer,
  verified,
  onSayHi,
  onVerify,
  onClose,
}: {
  card: SwipeTarget | null;
  answer: SwipeResponse | null;
  verified: boolean;
  onSayHi: () => void;
  onVerify: () => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const match = card && answer?.match ? answer.match : null;
  return (
    <Modal open={!!match} onClose={onClose} labelledBy="match-title" testId="match-sheet">
      {card && match ? (
        <div className="dialog-stack center">
          <span className="hero-icon hero-like" aria-hidden="true">
            ♥
          </span>
          <h2 id="match-title" className="display">
            {t('discover.match.title')}
          </h2>
          <p className="muted">{t('discover.match.body', { name: card.person.displayName })}</p>
          {card.listing ? (
            <p className="muted">{t('discover.match.room', { area: card.listing.area.name })}</p>
          ) : null}
          <p className="pill pill-score">
            {t('discover.match.score', { score: match.rishta.score })}
          </p>
          {match.rishta.agreements.length ? (
            <ul className="habit-chips center">
              {match.rishta.agreements.map((a) => (
                <li key={a.attribute}>{a.label}</li>
              ))}
            </ul>
          ) : null}
          {verified ? (
            <Button onClick={onSayHi} testId="match-say-hi">
              {t('discover.match.sayHi', { name: card.person.displayName })}
            </Button>
          ) : (
            <Button onClick={onVerify} testId="match-verify">
              {t('discover.match.verifyToSayHi')}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} testId="match-keep-swiping">
            {t('discover.match.keepSwiping')}
          </Button>
        </div>
      ) : null}
    </Modal>
  );
}

/** FR-DISC-08: today's likes are used; when they come back. */
export function LimitDialog({
  limit,
  open,
  onClose,
}: {
  limit: number;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <Modal open={open} onClose={onClose} labelledBy="limit-title" testId="limit-sheet">
      <div className="dialog-stack">
        <h2 id="limit-title" className="h3">
          {t('discover.limit.title', { limit })}
        </h2>
        <p className="muted">{t('discover.limit.body')}</p>
        <p className="muted">{t('discover.limit.biodata')}</p>
        <Button variant="secondary" onClick={onClose} testId="limit-later">
          {t('discover.limit.later')}
        </Button>
      </div>
    </Modal>
  );
}

/** Move Pass (FR-PAY-01): a super like with an optional short note. */
export function SuperLikeDialog({
  name,
  open,
  onSend,
  onClose,
}: {
  name: string;
  open: boolean;
  onSend: (note: string) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [note, setNote] = useState('');
  return (
    <Modal open={open} onClose={onClose} labelledBy="super-title" testId="super-like-sheet">
      <form
        className="dialog-stack"
        onSubmit={(e) => {
          e.preventDefault();
          onSend(note);
          setNote('');
        }}
      >
        <h2 id="super-title" className="h3">
          {t('discover.superLike.title', { name })}
        </h2>
        <p className="muted">{t('discover.superLike.body', { name })}</p>
        <label className="field">
          <span className="visually-hidden">{t('discover.superLike.placeholder')}</span>
          <input
            value={note}
            maxLength={140}
            placeholder={t('discover.superLike.placeholder')}
            onChange={(e) => setNote(e.target.value)}
            data-testid="super-like-note"
          />
        </label>
        <Button type="submit" testId="super-like-send">
          {t('discover.superLike.send')}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </form>
    </Modal>
  );
}

/** FR-DISC-11: why the deck is empty, and one-click fixes with counted numbers. */
export function EmptyDeck({
  hints,
  busy,
  onHint,
}: {
  hints: EmptyHint[] | null;
  busy: boolean;
  onHint: (hint: EmptyHint) => void;
}) {
  const { t, locale } = useT();
  const label = (h: EmptyHint): string => {
    switch (h.code) {
      case 'widen_budget':
        return t('discover.empty.widenBudget', {
          amount: formatINR(h.toMaxInr, locale),
          count: h.estimatedMore,
        });
      case 'widen_move_in':
        return t('discover.empty.widenMoveIn', {
          date: formatDate(h.toDate, locale),
          count: h.estimatedMore,
        });
      case 'add_areas':
        return t('discover.empty.addAreas', { count: h.estimatedMore });
      case 'verify_identity':
        return t('discover.empty.verify');
      case 'complete_profile':
        return t('discover.empty.completeProfile');
      case 'check_back_later':
        return t('discover.empty.checkBack');
    }
  };
  const actionable = (hints ?? []).filter((h) => h.code !== 'check_back_later');
  return (
    <section className="empty-deck" data-testid="deck-empty" aria-labelledby="empty-title">
      <span className="hero-icon" aria-hidden="true">
        ✦
      </span>
      <h2 id="empty-title">{t('discover.empty.title')}</h2>
      <p className="muted">{t('discover.empty.body')}</p>
      {actionable.map((h) => (
        <Button
          key={h.code}
          variant="secondary"
          disabled={busy}
          onClick={() => onHint(h)}
          testId={`hint-${h.code}`}
        >
          {label(h)}
        </Button>
      ))}
      {hints && actionable.length === 0 ? (
        <p className="muted small">{t('discover.empty.checkBack')}</p>
      ) : null}
    </section>
  );
}
