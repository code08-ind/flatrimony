import { describe, expect, it } from 'vitest';
import { localeOf } from '../src/lib/locale.js';

describe('the response language (Accept-Language)', () => {
  it.each([
    ['hi', 'hi'],
    ['en', 'en'],
    ['HI-in', 'hi'],
    ['hi-IN,hi;q=0.9,en;q=0.8', 'hi'],
    ['en-US,en;q=0.9,hi;q=0.8', 'en'],
    ['en;q=0.5, hi;q=0.9', 'hi'],
    ['fr-FR, hi;q=0.7', 'hi'],
    ['fr, de', 'en'],
    ['hi;q=0, en', 'en'],
    ['', 'en'],
    [undefined, 'en'],
  ] as const)('%s → %s', (header, locale) => {
    expect(localeOf(header)).toBe(locale);
  });
});
