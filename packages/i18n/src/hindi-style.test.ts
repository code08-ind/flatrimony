import { describe, expect, it } from 'vitest';
import { messages } from './index.js';

const hi = messages.hi;

/** Every Hindi string, with its key. */
function strings(o: unknown, prefix = ''): [string, string][] {
  return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
    typeof v === 'string' ? [[prefix + k, v] as [string, string]] : strings(v, `${prefix}${k}.`),
  );
}

const NUQTA = '़';

describe('Hindi copy style (docs/07 T0.12)', () => {
  it('each word has one spelling: with or without the nuqta, never both', () => {
    const forms = new Map<string, Set<string>>();
    for (const [, v] of strings(hi))
      for (const w of v.match(/[ऀ-ॿ]+/g) ?? []) {
        const base = w.replaceAll(NUQTA, '');
        forms.set(base, (forms.get(base) ?? new Set()).add(w));
      }
    const both = [...forms.values()].filter((s) => s.size > 1).map((s) => [...s]);
    expect(both).toEqual([]);
  });

  it('Hindi sentences name the tabs as the Hindi app shows them', () => {
    const tabs = hi.tabs as Record<string, string>;
    expect(tabs.myFlat).toBe('मेरा फ़्लैट');
    for (const [k, v] of strings(hi))
      if (/[ऀ-ॿ]/.test(v)) {
        expect(v, k).not.toMatch(/\bMy Flat\b/);
        expect(v, k).not.toMatch(/\bDiscover\b/);
      }
  });
});
