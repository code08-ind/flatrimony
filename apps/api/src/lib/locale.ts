/**
 * The language a response is written in (docs/05 §1: `Accept-Language`). The apps send `en` or
 * `hi`; browsers send lists with weights ("en-US,en;q=0.9,hi;q=0.8"). The best-weighted supported
 * language wins (ties go to the earlier one); anything else is English.
 */
import type { Locale } from '@flatrimony/i18n';

export function localeOf(header: string | string[] | undefined): Locale {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  let best: { locale: Locale; q: number } | null = null;
  for (const part of value.split(',').slice(0, 20)) {
    const [tag = '', ...params] = part.trim().split(';');
    const lang = tag.trim().toLowerCase().split('-')[0];
    if (lang !== 'hi' && lang !== 'en') continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.toLowerCase().startsWith('q='));
    const q = qParam === undefined ? 1 : Number(qParam.slice(2));
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!best || q > best.q) best = { locale: lang, q };
  }
  return best?.locale ?? 'en';
}
