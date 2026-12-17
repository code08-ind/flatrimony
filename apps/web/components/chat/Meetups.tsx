'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  canCheckIn,
  canShareFor,
  defaultStart,
  meetupActions,
  onDay,
  plannerDays,
  sameIstDay,
  startProblem,
  stepTime,
} from '@flatrimony/client';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import type { Meetup } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { Modal } from '../member/Modal';
import { Button, Notice } from '../ui';

/**
 * The Pehli Mulaqat planner on the website (docs/06 §8.10; FR-MEET-01), as on Android: a day (the
 * next two weeks), a time in 15-minute steps, and a public place, or in a room match a visit to the
 * flat. The safety line is always shown.
 */
export function MeetupPlanner({
  open,
  roomMatch,
  busy,
  problem,
  onClose,
  onPropose,
}: {
  open: boolean;
  roomMatch: boolean;
  busy: boolean;
  problem: MessageKey | null;
  onClose: () => void;
  onPropose: (plan: { startsAt: string; placeName: string; isFlatVisit: boolean }) => void;
}) {
  const { t, locale } = useT();
  const now = useMemo(() => new Date(), []);
  const [start, setStart] = useState(() => defaultStart(new Date()));
  const [place, setPlace] = useState('');
  const [flat, setFlat] = useState(false);
  const days = plannerDays(now);
  const timeProblem = startProblem(start, new Date());
  const placeName = flat ? t('meetup.theFlat') : place.trim();
  const shownProblem = timeProblem ?? problem;
  const earlier = stepTime(start, -1);
  const later = stepTime(start, 1);

  return (
    <Modal open={open} onClose={onClose} labelledBy="plan-title" testId="meetup-planner">
      <form
        className="dialog-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || timeProblem || !placeName) return;
          onPropose({ startsAt: start.toISOString(), placeName, isFlatVisit: flat });
        }}
      >
        <h2 id="plan-title" className="h3">
          {t('meetup.planTitle')}
        </h2>
        <fieldset className="group">
          <legend className="label">{t('meetup.day')}</legend>
          <div className="chips chips-scroll">
            {days.map((d) => (
              <label key={d.toISOString()} className="chip">
                <input
                  type="radio"
                  name="meetup-day"
                  checked={sameIstDay(d, start)}
                  onChange={() => setStart(onDay(d, start))}
                />
                <span>{formatDate(d, locale)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="stepper">
          <span className="stepper-label">{t('meetup.time')}</span>
          <div className="stepper-controls">
            <button
              type="button"
              aria-label={t('meetup.earlier')}
              disabled={earlier.getTime() === start.getTime()}
              onClick={() => setStart(earlier)}
              data-testid="meetup-earlier"
            >
              <span aria-hidden="true">−</span>
            </button>
            <output aria-live="polite" data-testid="meetup-time">
              {formatTime(start, locale)}
            </output>
            <button
              type="button"
              aria-label={t('meetup.later')}
              disabled={later.getTime() === start.getTime()}
              onClick={() => setStart(later)}
              data-testid="meetup-later"
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>
        </div>
        {roomMatch ? (
          <label className="check">
            <input
              type="checkbox"
              checked={flat}
              onChange={(e) => setFlat(e.target.checked)}
              data-testid="meetup-flat"
            />
            <span>{t('meetup.flatToggle')}</span>
          </label>
        ) : null}
        {!flat ? (
          <label className="field">
            <span>{t('meetup.place')}</span>
            <input
              value={place}
              maxLength={120}
              placeholder={t('meetup.placePlaceholder')}
              onChange={(e) => setPlace(e.target.value)}
              data-testid="meetup-place"
            />
          </label>
        ) : null}
        <p className="msg-warning">{t('meetup.safety')}</p>
        {shownProblem ? <Notice tone="error">{t(shownProblem)}</Notice> : null}
        <Button
          type="submit"
          busy={busy}
          disabled={!!timeProblem || !placeName}
          testId="meetup-propose"
        >
          {t('meetup.propose')}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          {t('meetup.cancelPlan')}
        </Button>
      </form>
    </Modal>
  );
}

/** A meet-up in the chat (docs/06 §8.10): when, where, its status, and what the caller can do. */
export function MeetupCard({
  meetup,
  me,
  name,
  busy,
  onAnswer,
  onSuggest,
  onCancel,
  onCheckIn,
  onShareLocation,
  sharing = false,
}: {
  meetup: Meetup;
  me: string;
  name: string;
  busy: boolean;
  onAnswer: (accept: boolean) => void;
  onSuggest: () => void;
  onCancel: () => void;
  onCheckIn: () => void;
  /** Starts safety sharing for this meet-up (T5.6; offered around its time). */
  onShareLocation?: () => void;
  /** Safety sharing is live already. */
  sharing?: boolean;
}) {
  const { t, locale } = useT();
  const actions = meetupActions(meetup, me, new Date());
  return (
    <li className="meetup" data-testid={`meetup-${meetup.id}`}>
      <div className="panel-head">
        <h2 className="h3">{meetup.isFlatVisit ? t('meetup.flatVisit') : t('meetup.title')}</h2>
        <span className={`pill ${meetup.status === 'accepted' ? 'pill-on' : 'pill-subtle'}`}>
          {t(`meetup.status.${meetup.status}`)}
        </span>
      </div>
      <p>
        {t('meetup.when', {
          date: formatDate(meetup.startsAt, locale),
          time: formatTime(meetup.startsAt, locale),
        })}
      </p>
      <p>{meetup.isFlatVisit ? t('meetup.theFlat') : meetup.placeName}</p>
      {actions.includes('answer') ? (
        <div className="meetup-actions">
          <Button busy={busy} onClick={() => onAnswer(true)} testId="meetup-accept">
            {t('meetup.accept')}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onAnswer(false)}
            testId="meetup-decline"
          >
            {t('meetup.decline')}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onSuggest} testId="meetup-suggest">
            {t('meetup.suggest')}
          </Button>
        </div>
      ) : null}
      {actions.includes('waiting') ? (
        <p className="muted small">{t('meetup.waiting', { name })}</p>
      ) : null}
      {meetup.checkedInBy.length ? (
        <p className="small" data-testid="meetup-checked-in">
          {meetup.checkedInBy
            .map((u) => (u === me ? t('meetup.checkedInYou') : t('meetup.checkedInThem', { name })))
            .join(' · ')}
        </p>
      ) : null}
      {canCheckIn(meetup, me, new Date()) ? (
        <>
          <Button busy={busy} onClick={onCheckIn} testId="meetup-check-in">
            {t('meetup.checkIn')}
          </Button>
          <p className="muted small">{t('meetup.checkInHint', { name })}</p>
        </>
      ) : null}
      {onShareLocation && !sharing && canShareFor(meetup, Date.now()) ? (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={onShareLocation}
          testId="meetup-share-location"
        >
          {t('safety.share.start')}
        </Button>
      ) : null}
      {actions.includes('cancel') ? (
        <Button variant="secondary" disabled={busy} onClick={onCancel} testId="meetup-cancel">
          {t('meetup.cancel')}
        </Button>
      ) : null}
    </li>
  );
}

/** "Still interested?" (docs/06 §8.10; FR-MEET-03): private; the other member never sees it. */
export function DecisionCard({
  name,
  mine,
  pakka,
  busy,
  onAnswer,
  stayHref,
}: {
  name: string;
  mine: boolean | null;
  pakka: boolean;
  busy: boolean;
  onAnswer: (yes: boolean) => void;
  /** Rishta pakka: start (or see) the stay together (v1.1; FR-PASS-02). */
  stayHref?: string;
}) {
  const { t } = useT();
  if (pakka)
    return (
      <div className="panel pakka" data-testid="decision-pakka">
        <p className="h3">{t('meetup.decision.pakka')}</p>
        {stayHref ? (
          <Link className="btn btn-primary" href={stayHref} data-testid="stay-open">
            {t('stay.chatStart')}
          </Link>
        ) : null}
      </div>
    );
  if (mine !== null)
    return (
      <div className="panel" data-testid="decision-waiting">
        <p>{t('meetup.decision.waiting', { name })}</p>
      </div>
    );
  return (
    <section className="panel" data-testid="decision-card" aria-labelledby="decision-title">
      <h2 id="decision-title" className="h3">
        {t('meetup.decision.question', { name })}
      </h2>
      <p className="muted small">{t('meetup.decision.private', { name })}</p>
      <div className="meetup-actions">
        <Button busy={busy} onClick={() => onAnswer(true)} testId="decision-yes">
          {t('meetup.decision.yes')}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => onAnswer(false)}
          testId="decision-no"
        >
          {t('meetup.decision.no')}
        </Button>
      </div>
    </section>
  );
}
