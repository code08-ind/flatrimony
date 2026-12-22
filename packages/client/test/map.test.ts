import { describe, expect, it } from 'vitest';
import {
  bboxParam,
  groupPins,
  mapKeyPresent,
  NCR_REGION,
  pinsCapped,
  regionInNcr,
  showMapToggle,
  type MapPin,
} from '../src/map.js';

const pin = (id: string, lat: number, lng: number, score: number): MapPin => ({
  listingId: `00000000-0000-4000-8000-00000000000${id}`,
  ownerId: `00000000-0000-4000-8000-0000000000a${id}`,
  approxLocation: { lat, lng },
  rentPerPersonInr: 9000,
  score,
});

describe('mapKeyPresent', () => {
  it('is false without a key, so the Map toggle stays hidden', () => {
    expect(mapKeyPresent(undefined)).toBe(false);
    expect(mapKeyPresent(null)).toBe(false);
    expect(mapKeyPresent('')).toBe(false);
    expect(mapKeyPresent('   ')).toBe(false);
    expect(mapKeyPresent('a-key')).toBe(true);
  });
});

describe('showMapToggle', () => {
  it('is hidden in a build without a key, and for people', () => {
    expect(showMapToggle(false, 'rooms')).toBe(false);
    expect(showMapToggle(true, 'people')).toBe(false);
    expect(showMapToggle(true, 'rooms')).toBe(true);
  });
});

describe('bboxParam', () => {
  it('turns a region into minLng,minLat,maxLng,maxLat', () => {
    expect(
      bboxParam({ latitude: 28.6, longitude: 77.2, latitudeDelta: 0.2, longitudeDelta: 0.4 }),
    ).toBe('77,28.5,77.4,28.7');
  });
  it('stays inside NCR for a region bigger than it', () => {
    expect(bboxParam({ latitude: 0, longitude: 0, latitudeDelta: 400, longitudeDelta: 400 })).toBe(
      '76,27.5,78.5,29.5',
    );
    expect(bboxParam(NCR_REGION)).toBe('76,27.5,78.5,29.5');
  });
  it('knows a region outside NCR has nothing to ask for', () => {
    expect(regionInNcr(NCR_REGION)).toBe(true);
    expect(
      regionInNcr({ latitude: 10, longitude: 70, latitudeDelta: 0.1, longitudeDelta: 0.1 }),
    ).toBe(false);
  });
});

describe('groupPins', () => {
  it('puts rooms in the same grid cell on one marker, best match first', () => {
    const groups = groupPins([
      pin('1', 28.5, 77.1, 60),
      pin('2', 28.6, 77.2, 70),
      pin('3', 28.5, 77.1, 90),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.pins.map((p) => p.score)).toEqual([90, 60]);
    expect(groups[1]!.pins).toHaveLength(1);
  });
  it('is empty for no pins', () => {
    expect(groupPins([])).toEqual([]);
  });
});

describe('pinsCapped', () => {
  it('is true only when the API hit its 200 pin cap', () => {
    expect(pinsCapped(199)).toBe(false);
    expect(pinsCapped(200)).toBe(true);
  });
});
