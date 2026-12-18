import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messages } from '@flatrimony/i18n';
import { LEGAL_PAGES, localHref, parseLegal, placeholdersIn, publishedLegal } from '../lib/legal';

const DIR = join(__dirname, '..', 'content', 'legal', 'policies');
const read = (page: string, locale: 'en' | 'hi') =>
  readFileSync(join(DIR, `${page}.${locale}.md`), 'utf8');

/** Only details the founder must give: nothing else may be left open in the text. */
const KNOWN = new Set([
  'EFFECTIVE_DATE',
  'POLICY_VERSION',
  'OPERATOR_NAMES',
  'POSTAL_ADDRESS',
  'CONTACT_PHONE',
  'SUPPORT_HOURS',
  'DPB_WEBSITE',
  'RETENTION_BAN_RECORDS',
  'RETENTION_AUDIT_LOGS',
  'RETENTION_PAYMENT_RECORDS',
  'GRIEVANCE_OFFICER_NAME',
  'GRIEVANCE_EMAIL',
  'JURISDICTION_CITY',
  'DIGILOCKER_PARTNER',
  'SMS_PROVIDER',
  'EMAIL_PROVIDER',
]);

describe('legal pages (docs/07 T0.15)', () => {
  it('every page has its English and Hindi text, with the title the site shows', () => {
    for (const page of LEGAL_PAGES)
      for (const locale of ['en', 'hi'] as const) {
        const doc = parseLegal(read(page, locale));
        expect(doc.title, `${page}.${locale}`).toBe(
          (messages[locale].web.legalPage.titles as Record<string, string>)[page],
        );
        expect(doc.blocks.length, `${page}.${locale}`).toBeGreaterThan(3);
        expect(doc.meta, `${page}.${locale}`).not.toBeNull();
      }
  });

  it('only known placeholders, the same in English and Hindi', () => {
    for (const page of LEGAL_PAGES) {
      const en = placeholdersIn(read(page, 'en'));
      const hi = placeholdersIn(read(page, 'hi'));
      expect(new Set(hi), page).toEqual(new Set(en));
      for (const name of en) expect(KNOWN.has(name), `${page}: {{${name}}}`).toBe(true);
    }
  });

  it('112 is the only emergency number the pages show', () => {
    for (const page of LEGAL_PAGES)
      for (const locale of ['en', 'hi'] as const) {
        const text = read(page, locale);
        expect(text, `${page}.${locale}`).not.toMatch(/\b(100|101|102|108|181|1091|1098|1930)\b/);
      }
    expect(read('grievance', 'en')).toContain('call 112');
  });

  it('links stay inside the site or go to official .gov.in pages', () => {
    for (const page of LEGAL_PAGES)
      for (const locale of ['en', 'hi'] as const)
        for (const m of read(page, locale).matchAll(/\]\(([^)]+)\)/g)) {
          const href = m[1]!;
          if (href.startsWith('/'))
            expect(LEGAL_PAGES as readonly string[], `${page}.${locale}`).toContain(href.slice(1));
          else expect(href, `${page}.${locale}`).toMatch(/^https:\/\/[a-z.]+\.gov\.in$/);
        }
  });

  it('unpublished while a placeholder remains; previewed locally only', () => {
    expect(publishedLegal('terms', 'en', { NODE_ENV: 'production' })).toBeNull();
    expect(
      publishedLegal('terms', 'en', { NODE_ENV: 'production', LEGAL_PREVIEW: '1' }),
    ).toBeNull();
    expect(
      publishedLegal('terms', 'en', { NODE_ENV: 'development', LEGAL_PREVIEW: '1' }),
    ).not.toBeNull();
  });

  it('parses headings, nested lists, tables, bold and links', () => {
    const doc = parseLegal(
      [
        '# Title',
        '',
        'Effective · v1',
        '',
        '## One',
        '',
        'A **bold** [link](/terms).',
        'Second line',
        '',
        '- item',
        '  - sub',
        '- next',
        '',
        '| A | B |',
        '| --- | --- |',
        '| 1 | 2 |',
      ].join('\n'),
    );
    expect(doc.title).toBe('Title');
    expect(doc.meta).toEqual([{ t: 'text', v: 'Effective · v1' }]);
    expect(doc.blocks[0]).toEqual({ t: 'h2', v: [{ t: 'text', v: 'One' }] });
    expect(doc.blocks[1]).toMatchObject({ t: 'p', lines: [expect.any(Array), expect.any(Array)] });
    expect(doc.blocks[2]).toEqual({
      t: 'ul',
      items: [
        { v: [{ t: 'text', v: 'item' }], sub: [[{ t: 'text', v: 'sub' }]] },
        { v: [{ t: 'text', v: 'next' }], sub: [] },
      ],
    });
    expect(doc.blocks[3]).toMatchObject({ t: 'table', rows: [expect.any(Array)] });
    expect(localHref('/terms', 'hi')).toBe('/hi/terms');
    expect(localHref('https://gac.gov.in', 'hi')).toBe('https://gac.gov.in');
  });
});
