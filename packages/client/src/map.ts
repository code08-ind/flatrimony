/**
 * The Discover map (FR-DISC-01; docs/05 §8.7 `GET /discover/map`): client logic shared by the
 * Android app and the website. The API decides which rooms may be shown and where: a pin is the
 * room's ~500 m public grid point (`listings.location_public`), never the address or the exact
 * point (docs/04 §8.2). This module only groups pins and builds the box to ask for.
 */
import { LIMITS, type MapPins } from '@flatrimony/shared';

export type MapPin = MapPins['pins'][number];

/** The API returns at most this many pins; a full answer means more rooms are off the edge. */
export const MAP_PIN_CAP = 200;
/** Wait this long after the map stops moving before asking for its pins again. */
export const MAP_DEBOUNCE_MS = 300;
export const pinsCapped = (count: number): boolean => count >= MAP_PIN_CAP;

/** The box the map starts on: all of Delhi NCR (the only area rooms can be in). */
export const NCR_BOX = LIMITS.ncrBounds;

/** The map is offered only when a Maps key is configured (the toggle is hidden without one). */
export const mapKeyPresent = (key: string | undefined | null): boolean =>
  typeof key === 'string' && key.trim() !== '';

/**
 * Whether Discover offers the Map toggle: the build has a Maps key (`mapEnabled`) and the member is
 * browsing rooms (pins are rooms; people have no place on a map).
 */
export const showMapToggle = (mapEnabled: boolean, mode: 'rooms' | 'people'): boolean =>
  mapEnabled && mode === 'rooms';

/** A visible map region as the Android map reports it (centre and span, in degrees). */
export interface MapRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

/** A region covering all of NCR, for the first view. */
export const NCR_REGION: MapRegion = {
  latitude: (NCR_BOX.minLat + NCR_BOX.maxLat) / 2,
  longitude: (NCR_BOX.minLng + NCR_BOX.maxLng) / 2,
  latitudeDelta: NCR_BOX.maxLat - NCR_BOX.minLat,
  longitudeDelta: NCR_BOX.maxLng - NCR_BOX.minLng,
};

const round = (n: number) => Math.round(n * 1e5) / 1e5;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * The `bbox=minLng,minLat,maxLng,maxLat` query value for a region, kept inside NCR (the API only
 * has rooms there, and a world-sized box would only waste the 200-pin cap).
 */
export function bboxParam(region: MapRegion): string {
  const minLng = clamp(
    region.longitude - region.longitudeDelta / 2,
    NCR_BOX.minLng,
    NCR_BOX.maxLng,
  );
  const maxLng = clamp(
    region.longitude + region.longitudeDelta / 2,
    NCR_BOX.minLng,
    NCR_BOX.maxLng,
  );
  const minLat = clamp(region.latitude - region.latitudeDelta / 2, NCR_BOX.minLat, NCR_BOX.maxLat);
  const maxLat = clamp(region.latitude + region.latitudeDelta / 2, NCR_BOX.minLat, NCR_BOX.maxLat);
  return [minLng, minLat, maxLng, maxLat].map(round).join(',');
}

/** False when the region lies outside NCR: the API refuses an empty box, so do not ask. */
export const regionInNcr = (region: MapRegion): boolean => {
  const [minLng, minLat, maxLng, maxLat] = bboxParam(region).split(',').map(Number) as [
    number,
    number,
    number,
    number,
  ];
  return minLng < maxLng && minLat < maxLat;
};

/** Rooms sharing one grid point: one marker, a list when tapped. Best match first. */
export interface PinGroup {
  key: string;
  location: MapPin['approxLocation'];
  pins: MapPin[];
}

/** Several rooms are often in the same ~500 m cell; stacking markers would hide all but one. */
export function groupPins(pins: readonly MapPin[]): PinGroup[] {
  const groups = new Map<string, PinGroup>();
  for (const pin of pins) {
    const key = `${pin.approxLocation.lat.toFixed(5)},${pin.approxLocation.lng.toFixed(5)}`;
    const group = groups.get(key) ?? { key, location: pin.approxLocation, pins: [] };
    group.pins.push(pin);
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    pins: [...g.pins].sort((a, b) => b.score - a.score),
  }));
}
