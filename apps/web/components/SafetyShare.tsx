'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatDate, formatTime, t, type Locale } from '@flatrimony/i18n';
import { PublicSafetyView, SAFETY_LIMITS } from '@flatrimony/shared';

type State =
  | { status: 'loading' }
  | { status: 'live'; view: PublicSafetyView }
  | { status: 'ended' }
  | { status: 'error' };

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const REFRESH_MS = 30_000;

const mapUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;

/**
 * The trusted contacts' page (T5.6): the member's first name, their last location (a link to the
 * map), the meet-up's place, day and time, and when sharing ends; 112 always. Reads the link's
 * token from the fragment and asks again every 30 seconds while open.
 */
export function SafetyShare({ locale }: { locale: Locale }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  const load = useCallback(async () => {
    const token = window.location.hash.slice(1);
    if (!TOKEN.test(token)) return setState({ status: 'ended' });
    try {
      const res = await fetch('/api/v1/public/safety', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      if (res.status === 410 || res.status === 404) return setState({ status: 'ended' });
      const parsed = PublicSafetyView.safeParse(await res.json());
      // A refused refresh keeps the last location on screen.
      setState((s) =>
        res.ok && parsed.success
          ? { status: 'live', view: parsed.data }
          : s.status === 'live'
            ? s
            : { status: 'error' },
      );
    } catch {
      setState((s) => (s.status === 'live' ? s : { status: 'error' }));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    window.addEventListener('hashchange', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('hashchange', load);
    };
  }, [load]);

  const call = (
    <a className="btn btn-danger" href={`tel:${SAFETY_LIMITS.emergencyNumber}`}>
      {t(locale, 'safety.sos.call')}
    </a>
  );

  if (state.status === 'loading')
    return (
      <main className="frame safety-page" aria-busy="true">
        <p className="muted">{t(locale, 'state.loading')}</p>
        <p>{t(locale, 'safety.page.call')}</p>
        {call}
      </main>
    );

  if (state.status !== 'live')
    return (
      <main className="frame safety-page">
        <h1>
          {state.status === 'ended'
            ? t(locale, 'safety.page.ended')
            : t(locale, 'safety.page.loadError')}
        </h1>
        {state.status === 'ended' && <p className="muted">{t(locale, 'safety.page.endedBody')}</p>}
        <p>{t(locale, 'safety.page.call')}</p>
        {call}
      </main>
    );

  const v = state.view;
  return (
    <main className={`frame safety-page${v.type === 'sos' ? ' safety-sos' : ''}`}>
      <h1>
        {t(locale, v.type === 'sos' ? 'safety.page.sosTitle' : 'safety.page.title', {
          name: v.firstName,
        })}
      </h1>
      <section className="card stack" aria-live="polite">
        {v.lastLocation ? (
          <>
            <p>
              {t(locale, 'safety.page.last', {
                time: formatTime(v.lastLocation.recordedAt, locale),
              })}
            </p>
            <a
              className="btn btn-primary"
              href={mapUrl(v.lastLocation.lat, v.lastLocation.lng)}
              target="_blank"
              rel="noreferrer noopener"
            >
              {t(locale, 'safety.page.openMap')}
            </a>
          </>
        ) : (
          <p className="muted">{t(locale, 'safety.page.noLocation')}</p>
        )}
        {v.meetup && (
          <p>
            {t(locale, 'safety.page.meetup', {
              place: v.meetup.placeName,
              time: `${formatDate(v.meetup.startsAt, locale)}, ${formatTime(v.meetup.startsAt, locale)}`,
            })}
          </p>
        )}
        <p className="muted">
          {t(locale, 'safety.page.ends', { time: formatTime(v.expiresAt, locale) })}
        </p>
      </section>
      <p>{t(locale, 'safety.page.call')}</p>
      {call}
      <p className="muted">{t(locale, 'safety.page.refresh')}</p>
    </main>
  );
}
