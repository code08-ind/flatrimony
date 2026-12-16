import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messages } from '@flatrimony/i18n';

/**
 * The Hindi legal pages speak like the Hindi app (docs/07 T0.12): each word spelled as the app
 * spells it (with or without the nuqta), and the app's menus named in Hindi, as members see them.
 */
const dir = join(import.meta.dirname, '../content/legal/policies');
const pages = readdirSync(dir)
  .filter((f) => f.endsWith('.hi.md'))
  .map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const);

const NUQTA = '़';
const words = (s: string) => s.match(/[ऀ-ॿ]+/g) ?? [];
function strings(o: unknown): string[] {
  return Object.values(o as Record<string, unknown>).flatMap((v) =>
    typeof v === 'string' ? [v] : strings(v),
  );
}
const appForms = new Map<string, Set<string>>();
for (const v of strings(messages.hi))
  for (const w of words(v)) {
    const base = w.replaceAll(NUQTA, '');
    appForms.set(base, (appForms.get(base) ?? new Set()).add(w));
  }

describe('Hindi legal pages follow the Hindi app', () => {
  it('found the six pages', () => expect(pages).toHaveLength(6));

  it('spell words as the app does', () => {
    const off: string[] = [];
    for (const [file, text] of pages)
      for (const w of words(text)) {
        const forms = appForms.get(w.replaceAll(NUQTA, ''));
        if (forms && !forms.has(w)) off.push(`${file}: ${w} (app: ${[...forms].join('/')})`);
      }
    expect([...new Set(off)]).toEqual([]);
  });

  it('name the app’s menus in Hindi', () => {
    for (const [file, text] of pages) {
      expect(text, file).not.toMatch(/Profile →|Your data and account|Download my data/);
      expect(text, file).not.toMatch(/भरोसेमंद संपर्क/);
    }
  });
});
