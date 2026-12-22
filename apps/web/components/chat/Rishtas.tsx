'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { lastMessageTime, LIST_POLL_MS, previewOf, rishtaSections } from '@flatrimony/client';
import { formatDate, formatTime } from '@flatrimony/i18n';
import type { MatchSummary, Me, Meetup } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import { fetchMatches, fetchUpcomingMeetups } from '../../lib/client/chat';
import { fetchLikesCount } from '../../lib/client/payments';
import { MemberShell } from '../member/MemberShell';
import { Notice } from '../ui';

export function RishtasScreen() {
  return <MemberShell>{(me) => <Rishtas me={me} />}</MemberShell>;
}

/**
 * Rishtas on the website (T5.3; FR-CHAT-01; docs/06 §8.9): upcoming meet-ups across every Rishta,
 * new Rishtas nobody has written in yet, then chats newest first with the last message and the
 * unread count. Refreshed every 15 s while the tab is visible.
 */
export function Rishtas({ me }: { me: Me }) {
  const { t, locale } = useT();
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [error, setError] = useState(false);
  const [upcoming, setUpcoming] = useState<Meetup[]>([]);
  /** People who liked the member and are not answered yet (Move Pass shows who, FR-PAY-01). */
  const [likes, setLikes] = useState<number | null>(null);

  const load = useCallback(async () => {
    void fetchLikesCount().then(setLikes);
    void fetchUpcomingMeetups().then((r) => r.ok && setUpcoming(r.data.data));
    const res = await fetchMatches();
    if (res.ok) {
      setMatches(res.data.data);
      setError(false);
    } else setError(true);
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const chatHref = (m: MatchSummary) => `/${locale}/chat/${m.id}`;
  const { fresh, chats } = rishtaSections(matches ?? []);
  const byId = new Map((matches ?? []).map((m) => [m.id, m]));
  const meetups = upcoming.flatMap((mu) => {
    const m = byId.get(mu.matchId);
    return m ? [{ meetup: mu, match: m }] : [];
  });

  return (
    <div className="rishtas">
      <h1>{t('tabs.rishtas')}</h1>
      {error ? <Notice tone="error">{t('web.member.rishtasLoadError')}</Notice> : null}
      {likes ? (
        <Link
          className="likes-banner"
          href={`/${locale}/${me.entitlements.movePass.active ? 'likes' : 'profile/move-pass'}`}
          data-testid="rishtas-likes"
        >
          <span className="likes-heart" aria-hidden="true">
            ♥
          </span>
          <span className="row-text">
            <strong>{t('rishtas.likes.count', { count: likes })}</strong>
            <span className="muted small">
              {me.entitlements.movePass.active
                ? t('rishtas.likes.see')
                : t('rishtas.likes.movePass')}
            </span>
          </span>
        </Link>
      ) : null}
      {matches === null && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}

      {meetups.length ? (
        <section aria-labelledby="upcoming-title" data-testid="rishtas-upcoming">
          <h2 id="upcoming-title" className="h3">
            {t('rishtas.upcoming')}
          </h2>
          <ul className="rows">
            {meetups.map(({ meetup, match }) => (
              <li key={meetup.id}>
                <Link className="row" href={chatHref(match)}>
                  <Avatar match={match} size={48} />
                  <span className="row-text">
                    <span className="row-top">
                      <strong>{match.other.displayName}</strong>
                      <span
                        className={`pill ${meetup.status === 'accepted' ? 'pill-on' : 'pill-subtle'}`}
                      >
                        {t(`meetup.status.${meetup.status}`)}
                      </span>
                    </span>
                    <span className="muted small">
                      {t('meetup.when', {
                        date: formatDate(meetup.startsAt, locale),
                        time: formatTime(meetup.startsAt, locale),
                      })}{' '}
                      · {meetup.isFlatVisit ? t('meetup.theFlat') : meetup.placeName}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {fresh.length ? (
        <section aria-labelledby="fresh-title">
          <h2 id="fresh-title" className="h3">
            {t('rishtas.newRishtas')}
          </h2>
          <ul className="fresh">
            {fresh.map((m) => (
              <li key={m.id}>
                <Link
                  href={chatHref(m)}
                  className="fresh-item"
                  data-testid={`rishta-new-${m.other.id}`}
                >
                  <Avatar match={m} size={64} />
                  <span className="visually-hidden">
                    {t('rishtas.sayHi', { name: m.other.displayName })}
                  </span>
                  <span aria-hidden="true">{m.other.displayName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {chats.length ? (
        <section aria-labelledby="chats-title">
          <h2 id="chats-title" className="h3">
            {t('rishtas.chats')}
          </h2>
          <ul className="rows" data-testid="rishtas-list">
            {chats.map((m) => (
              <li key={m.id}>
                <ChatRow match={m} me={me.id} href={chatHref(m)} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {matches && fresh.length === 0 && chats.length === 0 ? (
        <section className="empty-deck" data-testid="rishtas-empty">
          <h2>{t('rishtas.emptyTitle')}</h2>
          <p className="muted">{t('rishtas.emptyBody')}</p>
          <Link className="btn btn-primary" href={`/${locale}/discover`}>
            {t('tabs.discover')}
          </Link>
        </section>
      ) : null}
    </div>
  );
}

function ChatRow({ match, me, href }: { match: MatchSummary; me: string; href: string }) {
  const { t, locale } = useT();
  const preview = previewOf(match, me);
  const line =
    'text' in preview
      ? preview.mine
        ? t('rishtas.you', { text: preview.text })
        : preview.text
      : t(preview.key, preview.params);
  const unread = match.unreadCount > 0;
  return (
    <Link className="row" href={href} data-testid={`rishta-chat-${match.other.id}`}>
      <Avatar match={match} size={52} />
      <span className="row-text">
        <span className="row-top">
          <strong>
            {match.other.displayName}
            {match.other.verified ? (
              <span className="verified inline" title={t('chat.verified')}>
                <span aria-hidden="true">✓</span>
                <span className="visually-hidden">{t('chat.verified')}</span>
              </span>
            ) : null}
          </strong>
          {match.lastMessageAt ? (
            <span className="muted small">{lastMessageTime(match.lastMessageAt, locale)}</span>
          ) : null}
        </span>
        <span className="row-top">
          {match.lastMessage?.warning ? (
            <span className="warning-line">{t('rishtas.warning')}</span>
          ) : (
            <span className={unread ? 'preview' : 'preview muted'}>{line}</span>
          )}
          {unread ? (
            <span className="unread" data-testid={`rishta-unread-${match.other.id}`}>
              {match.unreadCount}
              <span className="visually-hidden">
                {' '}
                {t('rishtas.unread', { count: match.unreadCount })}
              </span>
            </span>
          ) : null}
        </span>
      </span>
    </Link>
  );
}

export function Avatar({ match, size }: { match: Pick<MatchSummary, 'other'>; size: number }) {
  return (
    <span
      className={match.other.verified ? 'avatar avatar-verified' : 'avatar'}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {match.other.photoUrl ? (
        <img src={match.other.photoUrl} alt="" />
      ) : (
        match.other.displayName.slice(0, 1)
      )}
    </span>
  );
}
