'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  bboxParam,
  groupPins,
  MAP_DEBOUNCE_MS,
  pinsCapped,
  NCR_REGION,
  regionInNcr,
  type MapPin,
  type PinGroup,
} from '@flatrimony/client';
import { formatINR } from '@flatrimony/i18n';
import { useConfig, useT } from '../../lib/client/app-context';
import { fetchMapPins } from '../../lib/client/discover';
import { loadGoogleMaps, type GMap, type GMarker } from '../../lib/client/google-maps';
import { Button, Notice } from '../ui';

/**
 * Discover's map on the website (FR-DISC-01; off unless the founder sets WEB_MAP_ENABLED and a
 * browser key, because web map loads are billed): rooms at their ~500 m public grid points. The
 * pins come from `GET /discover/map`, the deck's own visibility and ranking, so a room hidden from
 * the deck is not here either. Never an address or an exact point. The rooms of the pin you pick
 * are listed as links under the map, which also serves keyboard and screen-reader users.
 */
export function DiscoverMap() {
  const { t, locale } = useT();
  const { webMapKey } = useConfig();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<GMap | null>(null);
  const markers = useRef<GMarker[]>([]);
  const lastBox = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pins, setPins] = useState<MapPin[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selected, setSelected] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const groups = useMemo(() => groupPins(pins), [pins]);

  const load = useCallback(async (bbox: string) => {
    lastBox.current = bbox;
    const res = await fetchMapPins(bbox);
    if (lastBox.current !== bbox) return; // a newer box was asked for meanwhile
    if (!res) return setStatus('error');
    setPins(res.pins);
    setSelected(null);
    setStatus('ready');
  }, []);

  // The map itself, made once the script is there; a moved map asks for its own box.
  useEffect(() => {
    let live = true;
    setStatus('loading');
    loadGoogleMaps(webMapKey).then(
      (maps) => {
        if (!live || !el.current) return;
        // The effect can run again (a retry): never put a second map on the same element.
        if (map.current) return;
        const m = new maps.Map(el.current, {
          center: { lat: NCR_REGION.latitude, lng: NCR_REGION.longitude },
          zoom: 9,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          clickableIcons: false,
        });
        map.current = m;
        m.addListener('idle', () => {
          const b = m.getBounds();
          if (!b) return;
          const sw = b.getSouthWest();
          const ne = b.getNorthEast();
          const region = {
            latitude: (sw.lat() + ne.lat()) / 2,
            longitude: (sw.lng() + ne.lng()) / 2,
            latitudeDelta: ne.lat() - sw.lat(),
            longitudeDelta: ne.lng() - sw.lng(),
          };
          // Wait for the map to settle after a pan or zoom.
          clearTimeout(timer.current);
          if (regionInNcr(region))
            timer.current = setTimeout(() => void load(bboxParam(region)), MAP_DEBOUNCE_MS);
        });
      },
      () => live && setStatus('error'),
    );
    return () => {
      live = false;
      clearTimeout(timer.current);
    };
  }, [webMapKey, load, attempt]);

  // One marker per grid cell.
  useEffect(() => {
    const m = map.current;
    if (!m || !window.google?.maps) return;
    for (const old of markers.current) old.setMap(null);
    markers.current = groups.map((g) => {
      const marker = new window.google!.maps!.Marker({
        map: m,
        position: { lat: g.location.lat, lng: g.location.lng },
        title: pinTitle(g),
      });
      marker.addListener('click', () => setSelected(g.key));
      return marker;
    });
    function pinTitle(g: PinGroup) {
      return g.pins.length > 1
        ? t('discover.map.group', { count: g.pins.length })
        : t('discover.map.pin', { rent: formatINR(g.pins[0]!.rentPerPersonInr, locale) });
    }
  }, [groups, t, locale]);

  const chosen = groups.find((g) => g.key === selected) ?? null;
  return (
    <div className="stack" data-testid="discover-map">
      <p className="muted small">{t('discover.map.note')}</p>
      <div
        ref={el}
        role="region"
        aria-label={t('discover.map.label')}
        style={{ height: 420, borderRadius: 16, overflow: 'hidden' }}
      />
      {status === 'loading' ? (
        <p className="muted" role="status">
          {t('discover.map.loading')}
        </p>
      ) : null}
      {status === 'error' ? (
        <>
          <Notice tone="error">{t('discover.map.error')}</Notice>
          <Button
            variant="secondary"
            onClick={() => {
              if (map.current) void load(lastBox.current);
              else setAttempt((n) => n + 1);
              setStatus('loading');
            }}
          >
            {t('discover.map.retry')}
          </Button>
        </>
      ) : null}
      {status === 'ready' && pinsCapped(pins.length) ? (
        <p className="muted small">{t('discover.map.zoomIn')}</p>
      ) : null}
      {status === 'ready' && groups.length === 0 ? (
        <p className="muted">{t('discover.map.empty')}</p>
      ) : null}
      {chosen ? (
        <section aria-live="polite" data-testid="discover-map-sheet">
          {chosen.pins.length > 1 ? (
            <h2>{t('discover.map.group', { count: chosen.pins.length })}</h2>
          ) : null}
          <ul>
            {chosen.pins.map((p) => (
              <li key={p.listingId}>
                <Link href={`/${locale}/profiles/${p.ownerId}?listing=${p.listingId}`}>
                  {t('discover.map.row', {
                    rent: formatINR(p.rentPerPersonInr, locale),
                    score: p.score,
                  })}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
