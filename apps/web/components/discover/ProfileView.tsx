'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { languageName, passportFacts, type SwipeTarget } from '@flatrimony/client';
import { formatDate, formatINR, formatTimeOfDay, type MessageKey } from '@flatrimony/i18n';
import type { Lifestyle, ProfileDetail } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  fetchProfile,
  markAnswered,
  rememberedCard,
  sendSwipe,
  setPendingLimit,
  setPendingMatch,
} from '../../lib/client/discover';
import { MemberShell } from '../member/MemberShell';
import { MemberMenu } from '../member/MemberMenu';
import { Button, Notice } from '../ui';

/** The profile page: the member's pages frame around a profile. */
export function ProfileScreen({ userId }: { userId: string }) {
  return (
    <MemberShell>
      {() => (
        <Suspense>
          <ProfileView userId={userId} />
        </Suspense>
      )}
    </MemberShell>
  );
}

/**
 * A member's profile and room on the website (FR-DISC-05; design W03 "Room detail · Rishta
 * report"): photos, the Rishta report (score, what you agree on, the biggest difference,
 * neutrally), habits, the room's costs and details, the Flatmate Passport, and like or pass. A
 * profile the caller may not see (404) says it is not available.
 */
export function ProfileView({ userId }: { userId: string }) {
  const { t, locale } = useT();
  const router = useRouter();
  const params = useSearchParams();
  const listingId = params.get('listing');
  // Opened from a chat: already a match, so nothing to like or pass, and back means the chat.
  const match = params.get('match');
  const matchId = match && /^[0-9a-f-]{36}$/i.test(match) ? match : null;
  const card = rememberedCard(userId, listingId);
  const [detail, setDetail] = useState<ProfileDetail | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'gone' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const back = matchId ? `/${locale}/chat/${matchId}` : `/${locale}/discover`;
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void fetchProfile(userId, locale, listingId).then((res) => {
      if (!live) return;
      if (res.ok) {
        setDetail(res.detail);
        setStatus('ready');
      } else setStatus(res.status === 404 ? 'gone' : 'error');
    });
    return () => {
      live = false;
    };
  }, [userId, locale, listingId, attempt]);

  // A member opened by link (no remembered card) can still be liked or passed: the API checks the
  // person is in the caller's deck. A room opened by link comes with the profile, while it is live.
  const room = detail?.room;
  const target: SwipeTarget | undefined =
    card ??
    (detail && (!listingId || room)
      ? {
          person: { id: userId, displayName: detail.profile.displayName },
          ...(room ? { listing: room.listing } : {}),
        }
      : undefined);

  const answer = async (action: 'like' | 'pass') => {
    if (!target) return;
    if (action === 'like' && target.locked) return router.push(`/${locale}/verify`);
    setBusy(true);
    setError(null);
    const res = await sendSwipe(target, action, locale);
    setBusy(false);
    if (res.ok || res.problem.kind === 'skip') {
      markAnswered(target);
      if (res.ok && res.answer.matched) setPendingMatch(target, res.answer);
      return router.push(back);
    }
    if (res.problem.kind === 'verify') return router.push(`/${locale}/verify`);
    if (res.problem.kind === 'profile') return router.push(`/${locale}/profile/biodata`);
    if (res.problem.kind === 'limit') {
      setPendingLimit();
      return router.push(back);
    }
    setError(res.problem.message);
  };

  const backLink = (
    <Link className="back-link" href={back}>
      <span aria-hidden="true">←</span>
      {t(matchId ? 'chat.back' : 'discover.detail.back')}
    </Link>
  );

  if (status === 'loading')
    return (
      <p className="muted" role="status">
        {t('state.loading')}
      </p>
    );
  if (status !== 'ready' || !detail)
    return (
      <div className="stack">
        {backLink}
        <h1>{t(status === 'gone' ? 'discover.detail.notFound' : 'discover.errors.loadProfile')}</h1>
        {status === 'error' ? (
          <Button
            variant="secondary"
            onClick={() => {
              setStatus('loading');
              setAttempt((a) => a + 1);
            }}
          >
            {t('common.retry')}
          </Button>
        ) : null}
      </div>
    );

  const { profile, rishta } = detail;
  const listing = room?.listing ?? card?.listing;
  const verified = profile.badges.some((b) => b.type === 'identity_verified');
  const habits: [MessageKey, string | undefined][] = [
    ['profile.attributes.bedtime', timeOfDay(profile.lifestyle.bedtime, locale)],
    ['profile.attributes.wake_time', timeOfDay(profile.lifestyle.wakeTime, locale)],
    ['profile.attributes.cleaning', habitLabel(t, 'cleaning', profile.lifestyle.cleaning)],
    ['profile.attributes.smoking', habitLabel(t, 'smoking', profile.lifestyle.smoking)],
    ['profile.attributes.pets', habitLabel(t, 'pets', profile.lifestyle.pets)],
    ['profile.attributes.food', habitLabel(t, 'food', profile.lifestyle.food)],
  ];
  const photos = [
    ...(room?.photoUrls.length
      ? room.photoUrls
      : listing?.coverPhotoUrl
        ? [listing.coverPhotoUrl]
        : []),
    ...profile.photos.map((p) => p.url),
  ];
  const facts = passportFacts(profile.passport, t);
  const since = new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${profile.passport.memberSince}T00:00:00Z`));

  return (
    <div className="profile-view">
      <div className="profile-top">
        {backLink}
        <MemberMenu
          userId={userId}
          name={profile.displayName}
          listingId={listing?.id}
          onBlocked={() => router.push(matchId ? `/${locale}/rishtas` : `/${locale}/discover`)}
        />
      </div>
      {photos.length ? (
        // Scrolls sideways: focusable, so the arrow keys reach every photo.
        <ul
          className="gallery"
          tabIndex={0}
          aria-label={t('discover.detail.photos', { name: profile.displayName })}
        >
          {photos.map((src, i) => (
            <li key={src}>
              <img
                src={src}
                alt={t('discover.detail.photoOf', {
                  number: i + 1,
                  total: photos.length,
                  name: profile.displayName,
                })}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {listingId && !listing ? <Notice tone="info">{t('discover.detail.roomGone')}</Notice> : null}
      <div className="deck-name">
        <h1 data-testid="detail-name">
          {profile.age !== null
            ? t('discover.card.nameAge', { name: profile.displayName, age: profile.age })
            : profile.displayName}
        </h1>
        {verified ? (
          <span className="verified" title={t('discover.card.verified')}>
            <span aria-hidden="true">✓</span>
            <span className="visually-hidden">{t('discover.card.verified')}</span>
          </span>
        ) : null}
      </div>

      <section className="panel" data-testid="detail-rishta" aria-labelledby="rishta-title">
        <div className="panel-head">
          <h2 id="rishta-title">{t('discover.detail.rishta')}</h2>
          <span className="pill pill-score">
            {t('discover.card.match', { score: rishta.score })}
          </span>
        </div>
        {rishta.agreements.length ? (
          <>
            <h3 className="label">{t('discover.detail.agreements')}</h3>
            <ul className="ticks">
              {rishta.agreements.map((a) => (
                <li key={a.attribute}>{a.label}</li>
              ))}
            </ul>
          </>
        ) : null}
        {rishta.biggestGap ? (
          <>
            <h3 className="label">{t('discover.detail.gap')}</h3>
            <p>
              {t('discover.detail.gapLine', {
                label: rishta.biggestGap.label,
                you: rishta.biggestGap.you,
                name: profile.displayName,
                them: rishta.biggestGap.them,
              })}
            </p>
          </>
        ) : null}
      </section>

      {listing ? (
        <section className="panel" data-testid="detail-room" aria-labelledby="room-title">
          <h2 id="room-title">{t('discover.detail.room')}</h2>
          <p className="h3">{listing.title}</p>
          {room?.videoUrl ? <WalkthroughVideo src={room.videoUrl} /> : null}
          <dl className="facts">
            <Fact
              label={t('discover.detail.allIn')}
              value={formatINR(listing.trueMonthlyPerPersonInr, locale)}
            />
            <Fact
              label={t('discover.detail.rent')}
              value={formatINR(listing.rentPerPersonInr, locale)}
            />
            <Fact
              label={t('discover.detail.deposit')}
              value={formatINR(listing.depositPerPersonInr, locale)}
            />
            <Fact
              label={t('discover.detail.available')}
              value={formatDate(listing.availableFrom, locale)}
            />
          </dl>
          <p className="muted">
            {t('discover.detail.flatmates', {
              current: listing.currentFlatmates,
              total: listing.totalFlatmates,
            })}{' '}
            · {t('discover.detail.lease', { months: listing.minLeaseMonths })}
          </p>
          <p className="muted small">{t('discover.card.zeroBrokerage')}</p>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="habits-title">
        <h2 id="habits-title">{t('discover.detail.habits')}</h2>
        <dl className="facts">
          {habits.map(([key, value]) =>
            value ? <Fact key={key} label={t(key)} value={value} /> : null,
          )}
        </dl>
      </section>

      {profile.bio ? (
        <section className="panel" aria-labelledby="about-title">
          <h2 id="about-title">{t('discover.detail.about')}</h2>
          <p>{profile.bio}</p>
        </section>
      ) : null}
      {profile.languages.length ? (
        <section className="panel" data-testid="detail-languages" aria-labelledby="lang-title">
          <h2 id="lang-title">{t('discover.detail.languages')}</h2>
          <p>{profile.languages.map((l) => languageName(t, l)).join(' · ')}</p>
        </section>
      ) : null}

      <section className="panel" data-testid="detail-passport" aria-labelledby="passport-title">
        <h2 id="passport-title">{t('discover.detail.passport.title')}</h2>
        <dl className="facts">
          <Fact label={t('discover.detail.passport.identity')} value={facts.identity} />
          {facts.badges.length ? (
            <Fact label={t('discover.detail.passport.badges')} value={facts.badges.join(' · ')} />
          ) : null}
          <Fact label={t('discover.detail.passport.memberSince')} value={since} />
          <Fact label={t('discover.detail.passport.pastStays')} value={facts.pastStays} />
          <Fact label={t('discover.detail.passport.references')} value={facts.references} />
          <Fact
            label={t('discover.detail.passport.habits')}
            value={
              facts.habits.length ? facts.habits.join(' · ') : t('discover.detail.passport.noneYet')
            }
          />
        </dl>
      </section>

      {detail.references?.length ? (
        <section className="panel" data-testid="detail-references" aria-labelledby="refs-title">
          <h2 id="refs-title">{t('discover.detail.passport.referencesTitle')}</h2>
          {detail.references.map((r) => (
            <figure key={r.id} className="reference">
              <blockquote>{r.body}</blockquote>
              <figcaption className="muted small">
                {t('discover.detail.passport.referenceOn', {
                  date: formatDate(`${r.writtenOn}T06:30:00Z`, locale),
                })}
              </figcaption>
            </figure>
          ))}
        </section>
      ) : null}

      {target && !matchId ? (
        <div className="detail-actions">
          {error ? <Notice tone="error">{t(error)}</Notice> : null}
          <div className="deck-actions">
            <button
              type="button"
              className="round round-pass"
              aria-label={t('discover.actions.passLabel', { name: profile.displayName })}
              data-testid="detail-pass"
              disabled={busy}
              onClick={() => void answer('pass')}
            >
              <span aria-hidden="true">✕</span>
            </button>
            <button
              type="button"
              className="round round-like"
              aria-label={t('discover.actions.likeLabel', { name: profile.displayName })}
              data-testid="detail-like"
              disabled={busy}
              onClick={() => void answer('like')}
            >
              <span aria-hidden="true">♥</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The owner's walkthrough, filmed in the app (FR-LST-04): plays when asked to, never by itself. */
function WalkthroughVideo({ src }: { src: string }) {
  const { t } = useT();
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="muted">{t('discover.detail.videoError')}</p>;
  return (
    <figure className="walkthrough">
      <figcaption className="label">{t('discover.detail.video')}</figcaption>
      <video
        src={src}
        controls
        playsInline
        preload="metadata"
        aria-label={t('discover.detail.video')}
        onError={() => setFailed(true)}
        data-testid="detail-video"
      />
    </figure>
  );
}

/** "11:00 PM", as everywhere else; the answer as it is if it is not a time. */
function timeOfDay(value: string | undefined, locale: 'en' | 'hi') {
  return value && /^\d\d:\d\d$/.test(value) ? formatTimeOfDay(value, locale) : value;
}

function habitLabel(
  t: ReturnType<typeof useT>['t'],
  attribute: 'cleaning' | 'smoking' | 'pets' | 'food',
  value: Lifestyle[typeof attribute],
): string {
  if (attribute === 'pets' && value === 'no') return t('onboarding.habits.no_pets');
  return t(`onboarding.habits.${value}` as MessageKey);
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="fact">
      <dt className="muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
