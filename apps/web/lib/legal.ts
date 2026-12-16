/**
 * The legal pages' text (content/legal/policies/<page>.<locale>.md), reviewed against Indian law
 * (docs/07 T0.15, T6.11): Terms, Privacy Policy, Community Standards, Tenancy Guidelines, Refund
 * Policy and Grievance Redressal.
 *
 * The text uses a small Markdown subset: headings (#, ##, ###), paragraphs (a line break inside one
 * is kept), lists (- ), tables (| … |), **bold** and [links](/path). Company details nobody has
 * given yet are `{{PLACEHOLDERS}}` (the company's legal name, address, grievance officer, vendors):
 * a page is published only once none remain (`placeholdersIn`), so the site never shows a
 * placeholder or an invented detail. LEGAL_PREVIEW=1 shows the drafts locally for review.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locale } from '@flatrimony/i18n';

export const LEGAL_PAGES = [
  'terms',
  'privacy',
  'community-standards',
  'tenancy-guidelines',
  'refund-policy',
  'grievance',
] as const;
export type LegalPageId = (typeof LEGAL_PAGES)[number];

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; v: Inline[] }
  | { t: 'link'; href: string; v: Inline[] };
export type Block =
  | { t: 'h2' | 'h3'; v: Inline[] }
  | { t: 'p'; lines: Inline[][] }
  | { t: 'ul'; items: ListItem[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] };
/** A list item, with an optional nested list (one level: lines indented "  - "). */
export interface ListItem {
  v: Inline[];
  sub: Inline[][];
}
export interface LegalDoc {
  title: string;
  /** The line under the title (effective date and version). */
  meta: Inline[] | null;
  blocks: Block[];
}

const PLACEHOLDER = /\{\{([A-Z0-9_]+)\}\}/g;

/** The `{{NAMES}}` still to fill in, in order of first appearance. */
export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** **bold** and [text](href); everything else is text. */
export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ t: 'text', v: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'strong', v: inline(m[1]) });
    else out.push({ t: 'link', href: m[3]!, v: inline(m[2]!) });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => inline(c.trim()));

export function parseLegal(md: string): LegalDoc {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  let meta: Inline[] | null = null;
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.startsWith('# ')) {
      title = line.slice(2).trim();
      i += 1;
      continue;
    }
    if (line.startsWith('### ') || line.startsWith('## ')) {
      const level = line.startsWith('### ') ? 'h3' : 'h2';
      blocks.push({ t: level, v: inline(line.slice(level === 'h3' ? 4 : 3).trim()) });
      i += 1;
      continue;
    }
    if (line.startsWith('- ')) {
      const items: ListItem[] = [];
      while (i < lines.length && /^( {2})?- /.test(lines[i]!)) {
        const l = lines[i]!;
        if (l.startsWith('  - ') && items.length > 0)
          items[items.length - 1]!.sub.push(inline(l.slice(4).trim()));
        else items.push({ v: inline(l.slice(2).trim()), sub: [] });
        i += 1;
      }
      blocks.push({ t: 'ul', items });
      continue;
    }
    if (line.startsWith('|')) {
      const rowsText: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) {
        rowsText.push(lines[i]!);
        i += 1;
      }
      const [head, , ...body] = rowsText; // the second line is the --- separator
      blocks.push({ t: 'table', head: cells(head!), rows: body.map(cells) });
      continue;
    }
    const para: Inline[][] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#|- |\|)/.test(lines[i]!)) {
      para.push(inline(lines[i]!.trim()));
      i += 1;
    }
    // The first paragraph after the title is the effective date and version.
    if (meta === null && blocks.length === 0 && para.length === 1) meta = para[0]!;
    else blocks.push({ t: 'p', lines: para });
  }
  return { title, meta, blocks };
}

const contentDir = () => join(process.cwd(), 'content', 'legal', 'policies');

export function legalText(page: LegalPageId, locale: Locale): string {
  return readFileSync(join(contentDir(), `${page}.${locale}.md`), 'utf8');
}

/**
 * The page's document when it can be shown: every placeholder filled, or LEGAL_PREVIEW=1 (local
 * review only, refused in production builds). Otherwise null: the page says it is being prepared.
 */
export function publishedLegal(
  page: LegalPageId,
  locale: Locale,
  env: NodeJS.ProcessEnv = process.env,
): LegalDoc | null {
  const text = legalText(page, locale);
  const preview = env.LEGAL_PREVIEW === '1' && env.NODE_ENV !== 'production';
  if (placeholdersIn(text).length > 0 && !preview) return null;
  return parseLegal(text);
}

/** Site links in the text ("/privacy") point at the same language's page. */
export function localHref(href: string, locale: Locale): string {
  return href.startsWith('/') ? `/${locale}${href}` : href;
}
