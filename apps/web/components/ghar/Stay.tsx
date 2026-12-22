'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { addDays, dayWindow, istToday } from '@flatrimony/client';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import {
  REVIEW_LIMITS,
  type Me,
  type ReplacementOffer,
  type ReplacementRequest,
  type ReviewRound,
  type Stay,
  type StayMember,
} from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchMatch } from '../../lib/client/chat';
import {
  answerReplacementOffer,
  cancelReplacement,
  confirmStay,
  decideCandidate,
  fetchReplacement,
  fetchReplacementOffers,
  fetchReviewRound,
  leaveStay,
  startReplacement,
  startStay,
  stayOn,
  submitConfirmations,
  voteRemoval,
  writeReference,
  type StayResult,
} from '../../lib/client/stay';
import { MemberShell } from '../member/MemberShell';
import { Button, Notice } from '../ui';
import {
  DayStepper,
  GharPage,
  TextField,
  useConfirm,
  useDay,
  useOnOpen,
  useStayFor,
} from './pieces';

const STAY_ERRORS: Record<string, MessageKey> = {
  'stay.invalid_date': 'stay.error.invalidDate',
  'stay.already_in_stay': 'stay.error.alreadyInStay',
  'stay.not_moving_in': 'stay.error.notMovingIn',
  'replacement.closed': 'stay.error.replaced',
  'verification.required': 'stay.error.verify',
  'verification.other_party_pending': 'stay.error.otherVerify',
  network: 'stay.error.network',
};

export function StayScreen({ matchId }: { matchId?: string }) {
  return <MemberShell>{(me) => <YourStay me={me} matchId={matchId} />}</MemberShell>;
}

/**
 * Your stay on the website (v1.1; FR-PASS-02; docs/06 §8.12, §8.14), as on Android: start one from
 * a Rishta pakka chat (`?match=`), confirm one a flatmate started, see who lives there, move out
 * (or call off a stay not yet confirmed), and the open review round after moving out. A later day is
 * a plan: the home stays open until it is over, and the plan can be taken back. Everyone else
 * living there can agree to remove a housemate. A home that chose the caller as a replacement shows
 * here for their answer. Stays you moved out of count on your Flatmate Passport.
 */
function YourStay({ me, matchId }: { me: Me; matchId?: string }) {
  const { t, locale } = useT();
  const { stay, setStay, load, unreadable } = useStayFor(me.id);
  const [otherName, setOtherName] = useState('');
  const [round, setRound] = useState<ReviewRound | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const day = useDay();
  const today = istToday();
  const [picked, setPicked] = useState(today);

  const open = useCallback(() => {
    void (async () => {
      const r = await fetchReviewRound(locale);
      if (r.ok) setRound(r.data);
      await load();
      if (matchId) {
        const m = await fetchMatch(matchId, locale);
        if (m.ok) setOtherName(m.data.other.displayName);
      }
    })();
  }, [load, locale, matchId]);
  useOnOpen(open);

  const run = async (work: () => Promise<StayResult<Stay | null>>) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setStay(res.data);
        setError(null);
        // The Ghar link follows the stay.
        void load();
      } else setError(STAY_ERRORS[res.code] ?? 'stay.error.generic');
    } finally {
      setBusy(false);
    }
  };

  const mine = stay?.members.find((m) => m.userId === me.id);
  const others = stay?.members.filter((m) => m.userId !== me.id) ?? [];
  const removable = others.filter((m) => m.removal && !m.leftOn);
  const name = otherName || others[0]?.displayName || '';
  const window = stay ? dayWindow(today, mine?.joinedOn) : dayWindow(today);
  // The picked day, kept inside the window (moving out never before moving in).
  const chosen = picked < window.min ? window.min : picked > window.max ? window.max : picked;

  const moveOut = async () => {
    if (!stay) return;
    const yes = await confirm({
      title: t('stay.moveOutTitle', { date: day(chosen) }),
      body: t(chosen > today ? 'stay.moveOutLaterBody' : 'stay.moveOutBody'),
      confirmLabel: t('stay.moveOut'),
    });
    if (!yes) return;
    await run(() => leaveStay(stay.id, chosen));
    // Moving out opens a review round (FR-PASS-03).
    const r = await fetchReviewRound(locale);
    if (r.ok) setRound(r.data);
  };
  const takeBack = async () => {
    if (!stay) return;
    const yes = await confirm({
      title: t('stay.stayOnTitle'),
      body: t('stay.stayOnBody'),
      confirmLabel: t('stay.stayOn'),
    });
    if (yes) await run(() => stayOn(stay.id));
  };
  const voteOn = async (m: StayMember) => {
    if (!stay || !m.removal) return;
    if (m.removal.mine) return run(() => voteRemoval(stay.id, m.userId, false));
    const last = m.removal.votes + 1 >= m.removal.needed;
    const yes = await confirm({
      title: t('stay.remove.title', { name: m.displayName }),
      body: `${t('stay.remove.body', { name: m.displayName })}${
        last ? ` ${t('stay.remove.last', { name: m.displayName })}` : ''
      }`,
      confirmLabel: t('stay.remove.confirm'),
    });
    if (yes) await run(() => voteRemoval(stay.id, m.userId, true));
  };
  const callOff = async () => {
    if (!stay) return;
    const yes = await confirm({
      title: t('stay.callOffTitle'),
      body: t('stay.callOffBody'),
      confirmLabel: t('stay.callOff'),
    });
    if (yes) await run(() => leaveStay(stay.id, today));
  };

  const picker = (label: string) => (
    <DayStepper label={label} day={chosen} window={window} onChange={setPicked} />
  );

  return (
    <GharPage title={t('stay.title')} back="home" failed={unreadable ? open : undefined}>
      {dialog}
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      <Offers confirm={confirm} onMoved={open} />
      {round && !round.submitted ? (
        <section className="panel stack" data-testid="stay-review">
          <p>{t('review.openSub', { trigger: t(`review.trigger.${round.trigger}`) })}</p>
          <Link
            className="btn btn-primary"
            href={`/${locale}/profile/review`}
            data-testid="stay-review-open"
          >
            {t('review.open')}
          </Link>
        </section>
      ) : null}
      {stay === undefined && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {stay === null && matchId ? (
        <section className="panel stack" data-testid="stay-start">
          <h2 className="h3">{t('stay.startTitle', { name })}</h2>
          <p className="muted">{t('stay.startBody', { name })}</p>
          {picker(t('stay.startOn'))}
          <Button
            busy={busy}
            onClick={() => void run(() => startStay(matchId, chosen))}
            testId="stay-start-button"
          >
            {t('stay.start')}
          </Button>
        </section>
      ) : null}
      {stay === null && !matchId ? <p data-testid="stay-empty">{t('stay.empty')}</p> : null}
      {stay ? (
        <section className="panel" data-testid="stay-card">
          <p className="label" data-testid="stay-status">
            {t(`stay.status.${stay.status}`)}
          </p>
          <p className="muted small">{t('stay.since', { date: day(stay.startedOn) })}</p>
          <ul className="plain stay-members">
            {stay.members.map((m) => (
              <li key={m.userId} className="share-row">
                <span>
                  {m.userId === me.id ? t('stay.you', { name: m.displayName }) : m.displayName}
                </span>
                <span className="muted small">
                  {m.leftOn
                    ? t('stay.movedOut', { date: day(m.leftOn) })
                    : m.leavingOn
                      ? t('stay.leavingOn', { date: day(m.leavingOn) })
                      : m.confirmed
                        ? t('stay.confirmed')
                        : t('stay.notConfirmed')}
                </span>
              </li>
            ))}
          </ul>
          <p className="muted small">{t('stay.pastNote')}</p>
        </section>
      ) : null}
      {mine?.leavingOn ? (
        <section className="panel stack" data-testid="stay-leaving">
          <h2 className="h3">{t('stay.leavingTitle', { date: day(mine.leavingOn) })}</h2>
          <p className="muted">{t('stay.leavingBody')}</p>
          <Button
            variant="secondary"
            busy={busy}
            onClick={() => void takeBack()}
            testId="stay-take-back"
          >
            {t('stay.stayOn')}
          </Button>
        </section>
      ) : null}
      {stay?.status === 'pending_confirmation' && mine && !mine.confirmed ? (
        <section className="panel stack" data-testid="stay-confirm">
          <h2 className="h3">
            {t('stay.confirmTitle', {
              name: others.find((o) => o.userId === stay.createdBy)?.displayName ?? name,
              date: day(stay.startedOn),
            })}
          </h2>
          <p className="muted">{t('stay.confirmBody')}</p>
          <Button
            busy={busy}
            onClick={() => void run(() => confirmStay(stay.id))}
            testId="stay-confirm-button"
          >
            {t('stay.confirm')}
          </Button>
        </section>
      ) : null}
      {stay?.status === 'pending_confirmation' && mine?.confirmed ? (
        <p className="muted" data-testid="stay-waiting">
          {t('stay.waitingFor', { name })}
        </p>
      ) : null}
      {stay?.status === 'pending_confirmation' ? (
        <Button
          variant="secondary"
          busy={busy}
          onClick={() => void callOff()}
          testId="stay-call-off"
        >
          {t('stay.callOff')}
        </Button>
      ) : null}
      {stay?.status === 'active' ? (
        <Link className="btn btn-secondary" href={`/${locale}/ghar`} data-testid="stay-ghar">
          {t('ghar.title')}
        </Link>
      ) : null}
      {stay?.status === 'active' && stay.members.filter((m) => !m.leftOn).length > 1 ? (
        <Link
          className="btn btn-secondary"
          href={`/${locale}/profile/replacement`}
          data-testid="stay-replacement"
        >
          {t('replacement.row')}
        </Link>
      ) : null}
      {stay?.status === 'active' ? (
        <section className="panel stack" data-testid="stay-move-out">
          {picker(t('stay.moveOutOn'))}
          <Button
            variant="secondary"
            busy={busy}
            onClick={() => void moveOut()}
            testId="stay-move-out-button"
          >
            {t(mine?.leavingOn ? 'stay.changeDay' : 'stay.moveOut')}
          </Button>
        </section>
      ) : null}
      {removable.length ? (
        <section className="panel stack" data-testid="stay-removals">
          {removable.map((m) => (
            <div key={m.userId} data-testid={`stay-removal-${m.userId}`}>
              {m.removal && m.removal.votes > 0 ? (
                <p>
                  {t('stay.remove.votes', {
                    votes: m.removal.votes,
                    needed: m.removal.needed,
                    name: m.displayName,
                  })}
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn-text"
                disabled={busy}
                onClick={() => void voteOn(m)}
                data-testid={`stay-remove-${m.userId}`}
              >
                {t(m.removal?.mine ? 'stay.remove.undo' : 'stay.remove.action', {
                  name: m.displayName,
                })}
              </button>
            </div>
          ))}
        </section>
      ) : null}
    </GharPage>
  );
}

const OFFER_ERRORS: Record<string, MessageKey> = {
  'stay.already_in_stay': 'stay.offer.busy',
  'verification.required': 'stay.offer.verify',
  not_found: 'stay.offer.gone',
  network: 'stay.error.network',
};

/**
 * Homes that chose the caller for a room (FR-REPL-03): nobody joins a home without saying yes, and
 * everyone in one is verified.
 */
function Offers({
  confirm,
  onMoved,
}: {
  /** The page's own "Are you sure?": one dialog on the page. */
  confirm: ReturnType<typeof useConfirm>['confirm'];
  onMoved: () => void;
}) {
  const { t, locale } = useT();
  const [offers, setOffers] = useState<ReplacementOffer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const day = useDay();
  const load = useCallback(async () => {
    const r = await fetchReplacementOffers();
    if (r.ok) setOffers(r.data);
  }, []);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const answer = async (o: ReplacementOffer, accept: boolean) => {
    const yes = await confirm({
      title: t(accept ? 'stay.offer.acceptTitle' : 'stay.offer.declineTitle'),
      body: t(accept ? 'stay.offer.acceptBody' : 'stay.offer.declineBody'),
      confirmLabel: t(accept ? 'stay.offer.accept' : 'stay.offer.decline'),
    });
    if (!yes) return;
    setBusy(true);
    const r = await answerReplacementOffer(o.requestId, accept);
    setBusy(false);
    setError(r.ok ? null : r.code);
    if (r.ok && accept) {
      setMoved(o.moveInOn);
      onMoved();
    }
    // Not on a refusal the member can fix: the room is still theirs to take.
    if (r.ok || r.code === 'not_found') void load();
  };

  return (
    <>
      {moved ? (
        <Notice tone="info">
          <span data-testid="offer-done">{t('stay.offer.done', { date: day(moved) })}</span>
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="error">{t(OFFER_ERRORS[error] ?? 'stay.error.generic')}</Notice>
      ) : null}
      {error === 'verification.required' ? (
        <Link className="btn btn-primary" href={`/${locale}/verify`} data-testid="offer-verify">
          {t('stay.offer.verifyAction')}
        </Link>
      ) : null}
      {offers.map((o) => (
        <section
          key={o.requestId}
          className="panel stack"
          aria-labelledby={`offer-${o.requestId}`}
          data-testid="stay-offer"
        >
          <h2 id={`offer-${o.requestId}`} className="h3">
            {t('stay.offer.title')}
          </h2>
          <p>
            {t('stay.offer.body', {
              room: o.listingTitle,
              area: o.area,
              names: new Intl.ListFormat(locale === 'hi' ? 'hi-IN' : 'en-IN').format(o.flatmates),
              date: day(o.moveInOn),
            })}
          </p>
          <div className="actions">
            <Button busy={busy} onClick={() => void answer(o, true)} testId="offer-accept">
              {t('stay.offer.accept')}
            </Button>
            <Button
              variant="secondary"
              busy={busy}
              onClick={() => void answer(o, false)}
              testId="offer-decline"
            >
              {t('stay.offer.decline')}
            </Button>
          </div>
        </section>
      ))}
    </>
  );
}

type Verdict = 'confirmed' | 'disputed';

export function ReviewScreen() {
  return <MemberShell>{() => <Review />}</MemberShell>;
}

/**
 * Review your flatmates on the website (v1.1; FR-PASS-03, 04; docs/06 §8.12), as on Android: for
 * each other member of the round, Yes or No for each habit (unanswered is fine) and an optional
 * reference. Double-blind: nobody sees anyone's answers until everyone has submitted or 14 days
 * pass. Answers can be changed until then.
 */
function Review() {
  const { t, locale } = useT();
  const [round, setRound] = useState<ReviewRound | null | undefined>(undefined);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchReviewRound(locale);
    if (!res.ok) return setError('review.error');
    setError(null);
    setRound(res.data);
    if (res.data) {
      setVerdicts(
        Object.fromEntries(
          res.data.mine.confirmations.map((c) => [`${c.toUserId}:${c.tagId}`, c.verdict]),
        ),
      );
      setRefs(Object.fromEntries(res.data.mine.references.map((r) => [r.toUserId, r.body])));
      setSent(res.data.submitted);
    }
  }, [locale]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const toggle = (key: string, v: Verdict) =>
    setVerdicts((all) => {
      const next = { ...all };
      if (next[key] === v) delete next[key];
      else next[key] = v;
      return next;
    });
  const tooShort = Object.values(refs).some(
    (body) => body.trim().length > 0 && body.trim().length < REVIEW_LIMITS.referenceMinChars,
  );

  const submit = async () => {
    if (!round || tooShort) return;
    setBusy(true);
    try {
      for (const m of round.members) {
        const body = refs[m.userId]?.trim();
        if (!body) continue;
        const res = await writeReference(round.id, m.userId, body);
        if (!res.ok)
          return setError(res.code === 'review.closed' ? 'review.closed' : 'review.error');
      }
      const res = await submitConfirmations(
        round.id,
        Object.entries(verdicts).map(([key, verdict]) => {
          const [toUserId, tagId] = key.split(':') as [string, string];
          return { toUserId, tagId, verdict };
        }),
      );
      if (!res.ok) return setError(res.code === 'review.closed' ? 'review.closed' : 'review.error');
      setError(null);
      setSent(true);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const reveal = round ? formatDate(round.revealAt, locale) : '';

  return (
    <GharPage title={t('review.title')} back="profile/stay">
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {round === undefined && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {round === null ? <p data-testid="review-none">{t('review.none')}</p> : null}
      {round ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <p className="label">{t(`review.trigger.${round.trigger}`)}</p>
          <p className="muted">{t('review.intro', { date: reveal })}</p>
          {sent ? (
            <div className="panel" data-testid="review-sent">
              <p className="label done">{t('review.submitted', { date: reveal })}</p>
              {round.waitingFor > 0 ? (
                <p className="muted small">{t('review.waiting', { count: round.waitingFor })}</p>
              ) : null}
            </div>
          ) : null}
          {round.members.map((m) => (
            <section key={m.userId} className="panel stack" aria-labelledby={`about-${m.userId}`}>
              <h2 id={`about-${m.userId}`} className="h3">
                {t('review.about', { name: m.displayName })}
              </h2>
              {round.tags.map((tag) => {
                const key = `${m.userId}:${tag.id}`;
                return (
                  <fieldset
                    key={tag.id}
                    className="group review-tag"
                    data-testid={`review-${m.userId}-${tag.id}`}
                  >
                    <legend>{tag.label}</legend>
                    <div className="chips">
                      {(['confirmed', 'disputed'] as const).map((v) => (
                        <label key={v} className="chip">
                          {/* One answer per habit; choosing the picked one again clears it (unanswered is fine). */}
                          <input
                            type="radio"
                            name={key}
                            value={v}
                            checked={verdicts[key] === v}
                            onChange={() => undefined}
                            onClick={() => toggle(key, v)}
                          />
                          <span>{v === 'confirmed' ? t('review.yes') : t('review.no')}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                );
              })}
              <TextField
                label={t('review.referenceLabel', { name: m.displayName })}
                value={refs[m.userId] ?? ''}
                onChange={(v) => setRefs((all) => ({ ...all, [m.userId]: v }))}
                multiline
                maxLength={REVIEW_LIMITS.referenceMaxChars}
                hint={t('review.referenceHint', { name: m.displayName })}
                testId={`review-reference-${m.userId}`}
              />
            </section>
          ))}
          {tooShort ? <Notice tone="error">{t('review.referenceShort')}</Notice> : null}
          <Button type="submit" busy={busy} disabled={tooShort} testId="review-submit">
            {t('review.submit')}
          </Button>
        </form>
      ) : null}
    </GharPage>
  );
}

const REPLACEMENT_ERRORS: Record<string, MessageKey> = {
  'replacement.candidate_busy': 'replacement.busy',
  'replacement.alone': 'replacement.alone',
};

export function ReplacementScreen() {
  return <MemberShell>{(me) => <Replacement me={me} />}</MemberShell>;
}

/**
 * Find a replacement on the website (v1.1; FR-REPL-01..03; docs/01 §12), as on Android: the member
 * moving out picks a date; the stay's listing is copied as their draft to finish and publish;
 * people who like it appear; every member staying says yes or no to each; when all say yes, the
 * person is asked, and joins on that date once they (verified) agree.
 */
function Replacement({ me }: { me: Me }) {
  const { t, locale } = useT();
  const { stay, load: loadStay, unreadable } = useStayFor(me.id);
  const [request, setRequest] = useState<ReplacementRequest | null | undefined>(undefined);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const day = useDay();
  const today = istToday();
  const window = { min: today, max: addDays(today, 60) };
  const [picked, setPicked] = useState(addDays(today, 30));

  const load = useCallback(async () => {
    const s = await loadStay();
    if (!s) return setRequest(null);
    const res = await fetchReplacement(s.id);
    if (res.ok) setRequest(res.data);
    else setError('replacement.error');
  }, [loadStay]);
  useOnOpen(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (work: () => Promise<StayResult<ReplacementRequest>>) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setRequest(res.data);
        setError(null);
      } else setError(REPLACEMENT_ERRORS[res.code] ?? 'replacement.error');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!request) return;
    const yes = await confirm({
      title: t('replacement.cancelTitle'),
      body: t('replacement.cancelBody'),
      confirmLabel: t('replacement.cancel'),
    });
    if (!yes) return;
    setBusy(true);
    try {
      const res = await cancelReplacement(request.id);
      if (res.ok) setRequest(null);
      else setError('replacement.error');
    } finally {
      setBusy(false);
    }
  };

  const open = request?.status === 'open' ? request : null;
  const leaving = !!open && open.leavingUserId === me.id;
  const staying = !!open && !leaving;

  return (
    <GharPage
      title={t('replacement.title')}
      intro={t('replacement.intro')}
      back="profile/stay"
      failed={unreadable ? () => void load() : undefined}
    >
      {dialog}
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {request === undefined && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {request?.status === 'filled' ? (
        <p className="panel label done" data-testid="replacement-filled">
          {t('replacement.filled', {
            name: request.acceptedName ?? '',
            date: day(request.moveOutOn),
          })}
        </p>
      ) : null}
      {!open &&
      request?.status !== 'filled' &&
      stay?.status === 'active' &&
      request !== undefined ? (
        <section className="panel stack" data-testid="replacement-start">
          <DayStepper
            label={t('replacement.moveOutOn')}
            day={picked}
            window={window}
            onChange={setPicked}
          />
          <Button
            busy={busy}
            onClick={() => stay && void run(() => startReplacement(stay.id, picked))}
            testId="replacement-start-button"
          >
            {t('replacement.start')}
          </Button>
        </section>
      ) : null}
      {staying && open ? (
        <p className="panel" data-testid="replacement-leaving">
          {t('replacement.leaving', {
            name: open.leavingName ?? '',
            date: day(open.moveOutOn),
          })}
        </p>
      ) : null}
      {leaving && open ? (
        <section className="panel stack" data-testid="replacement-listing">
          <p>
            {!open.listingId
              ? t('replacement.listingNone')
              : open.listingStatus === 'active'
                ? t('replacement.listingLive')
                : t('replacement.listingDraft')}
          </p>
          {!open.listingId ? (
            <Link
              className="btn btn-secondary"
              href={`/${locale}/listings/edit?replacement=${open.id}`}
              data-testid="replacement-create-listing"
            >
              {t('replacement.createListing')}
            </Link>
          ) : null}
          {open.listingId && open.listingStatus !== 'active' ? (
            <Link
              className="btn btn-secondary"
              href={`/${locale}/listings/edit?id=${open.listingId}&replacement=1`}
              data-testid="replacement-finish-listing"
            >
              {t('replacement.finishListing')}
            </Link>
          ) : null}
        </section>
      ) : null}
      {open ? (
        <section className="stack" aria-labelledby="candidates-title">
          <h2 id="candidates-title" className="h3">
            {t('replacement.candidates')}
          </h2>
          {open.candidates.length === 0 ? (
            <p className="muted">{t('replacement.noCandidates')}</p>
          ) : null}
          <ul className="cards-list">
            {open.candidates.map((c) => {
              const mine = c.approvals.find((a) => a.approverId === me.id)?.verdict;
              return (
                <li key={c.userId} className="panel" data-testid={`candidate-${c.userId}`}>
                  <p className="label">{c.displayName}</p>
                  <p className="muted small">{t(`replacement.${c.status}`)}</p>
                  {!c.verified && c.status !== 'declined' ? (
                    <p className="muted small">{t('replacement.notVerified')}</p>
                  ) : null}
                  <Link className="link" href={`/${locale}/profiles/${c.userId}`}>
                    {t('replacement.profile')}
                    <span className="visually-hidden">: {c.displayName}</span>
                  </Link>
                  {staying && c.status !== 'declined' ? (
                    <div className="actions">
                      <Button
                        busy={busy}
                        disabled={mine === 'approved'}
                        onClick={() =>
                          void run(() => decideCandidate(open.id, c.userId, 'approved'))
                        }
                        testId={`candidate-approve-${c.userId}`}
                      >
                        {t('replacement.approve')}
                      </Button>
                      <Button
                        variant="secondary"
                        busy={busy}
                        disabled={mine === 'rejected'}
                        onClick={() =>
                          void run(() => decideCandidate(open.id, c.userId, 'rejected'))
                        }
                        testId={`candidate-reject-${c.userId}`}
                      >
                        {t('replacement.reject')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {leaving ? (
        <Button
          variant="secondary"
          busy={busy}
          onClick={() => void cancel()}
          testId="replacement-cancel"
        >
          {t('replacement.cancel')}
        </Button>
      ) : null}
    </GharPage>
  );
}
