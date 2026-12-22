'use client';

/**
 * Loads the Google Maps JavaScript API once (T16.5; FR-DISC-01), only when the founder turned the
 * website's map on (`WEB_MAP_ENABLED`; every web map load is billed, docs/launch/lean-launch-plan.md).
 * The script is added by our own nonced script, which the page's CSP trusts (`strict-dynamic`).
 * Dynamic library loading: https://developers.google.com/maps/documentation/javascript/load-maps-js-api
 */

/** The small part of the Maps JavaScript API this site uses (no @types/google.maps dependency). */
export interface GMap {
  addListener(event: 'idle', handler: () => void): void;
  getBounds():
    | {
        getSouthWest(): { lat(): number; lng(): number };
        getNorthEast(): { lat(): number; lng(): number };
      }
    | null
    | undefined;
}
export interface GMarker {
  setMap(map: GMap | null): void;
  addListener(event: 'click', handler: () => void): void;
}
export interface GMaps {
  Map: new (
    el: HTMLElement,
    opts: {
      center: { lat: number; lng: number };
      zoom: number;
      mapTypeControl?: boolean;
      streetViewControl?: boolean;
      fullscreenControl?: boolean;
      clickableIcons?: boolean;
    },
  ) => GMap;
  Marker: new (opts: {
    map: GMap;
    position: { lat: number; lng: number };
    title?: string;
  }) => GMarker;
}

declare global {
  interface Window {
    google?: { maps?: GMaps & { importLibrary?: (name: string) => Promise<unknown> } };
  }
}

let loading: Promise<GMaps> | null = null;

/** The Maps API, loaded on first use. Rejects when the script cannot load (blocked or offline). */
export function loadGoogleMaps(key: string, doc: Document = document): Promise<GMaps> {
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  loading ??= new Promise<GMaps>((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      key,
      v: 'weekly',
      loading: 'async',
    }).toString()}`;
    script.async = true;
    script.onerror = () => {
      loading = null; // allow a retry
      reject(new Error('maps script failed'));
    };
    script.onload = () => {
      const maps = window.google?.maps;
      if (!maps?.importLibrary) {
        loading = null;
        return reject(new Error('maps api missing'));
      }
      // The classes this site uses live in the "maps" and "marker" libraries.
      Promise.all([maps.importLibrary('maps'), maps.importLibrary('marker')]).then(
        () => resolve(window.google!.maps as GMaps),
        () => {
          loading = null;
          reject(new Error('maps libraries failed'));
        },
      );
    };
    doc.head.appendChild(script);
  });
  return loading;
}
