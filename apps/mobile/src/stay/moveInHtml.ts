/**
 * The move-in log as a printable page (FR-MOVE-04, P1): the app turns it into a PDF on the phone
 * (expo-print), so Hindi text is shaped by the system like everywhere else in the app. Pure, so it is
 * unit tested. Everything from members is escaped. No address: the log is about the rooms, and the
 * flat's address stays private.
 */
import { formatDate, formatTime, type Locale } from '@flatrimony/i18n';
import type { MoveInLog, Stay } from '@flatrimony/shared';

type T = (key: string, values?: Record<string, string | number>) => string;

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const when = (iso: string, locale: Locale) =>
  `${formatDate(iso, locale)}, ${formatTime(iso, locale)}`;

export function moveInLogHtml(
  log: MoveInLog,
  stay: Pick<Stay, 'startedOn' | 'members'>,
  opts: {
    t: T;
    locale: Locale;
    /** Photo sources by item id (data: URIs where loaded, else the signed link). */
    photos: Record<string, string | null>;
    generatedAt: string;
  },
): string {
  const { t, locale } = opts;
  const e = escapeHtml;
  const status = log.lockedAt
    ? `<p class="ok">${e(t('moveIn.pdf.locked', { date: when(log.lockedAt, locale) }))}</p>
       <p class="mono">${e(t('moveIn.pdf.fingerprint'))}: ${e(log.contentHash ?? '')}</p>`
    : `<p class="warn">${e(t('moveIn.pdf.notLocked'))}</p>`;
  const signatures = log.signatures.length
    ? `<ul>${log.signatures
        .map((s) => `<li>${e(s.displayName)} · ${e(when(s.signedAt, locale))}</li>`)
        .join('')}</ul>`
    : `<p>${e(t('moveIn.pdf.noSignatures'))}</p>`;
  const items = log.items
    .map((i) => {
      const src = opts.photos[i.id] ?? i.url;
      return `<section class="item">
  ${src ? `<img src="${e(src)}" alt="${e(i.roomLabel)}">` : ''}
  <h3>${e(i.roomLabel)}</h3>
  ${i.note ? `<p>${e(i.note)}</p>` : ''}
  <p class="meta">${e(t('moveIn.pdf.taken', { date: when(i.takenAt, locale) }))}${
    i.location
      ? ` · ${e(t('moveIn.pdf.place', { lat: i.location.lat.toFixed(4), lng: i.location.lng.toFixed(4) }))}`
      : ''
  }</p>
  <p class="mono">SHA-256: ${e(i.sha256)}</p>
</section>`;
    })
    .join('\n');
  const members = stay.members.map((m) => e(m.displayName)).join(', ');
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(t('moveIn.title'))}</title>
<style>
  body { font-family: sans-serif; color: #17131f; margin: 24px; font-size: 13px; line-height: 1.45; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 20px 0 6px; }
  h3 { font-size: 14px; margin: 8px 0 2px; }
  .meta, .mono { color: #5c5566; font-size: 11px; }
  .mono { font-family: monospace; word-break: break-all; }
  .ok { color: #1b6b3a; font-weight: bold; }
  .warn { color: #8a5a00; font-weight: bold; }
  .item { page-break-inside: avoid; border-top: 1px solid #e4e0ea; padding-top: 10px; margin-top: 10px; }
  img { max-width: 100%; max-height: 360px; border-radius: 8px; }
  footer { margin-top: 24px; color: #5c5566; font-size: 11px; }
</style>
</head>
<body>
<h1>${e(t('moveIn.title'))}</h1>
<p>${e(t('moveIn.pdf.stay', { names: members, date: formatDate(`${stay.startedOn}T06:30:00Z`, locale) }))}</p>
${status}
<h2>${e(t('moveIn.pdf.signatures'))}</h2>
${signatures}
<h2>${e(t('moveIn.pdf.photos', { count: log.items.length }))}</h2>
${items}
<footer>${e(t('moveIn.pdf.footer', { date: when(opts.generatedAt, locale) }))}</footer>
</body>
</html>`;
}
