import { formatDate, formatTime, type Locale } from '@flatrimony/i18n';

/** The India-time day, as YYYY-MM-DD. */
const dayOf = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** When a message was sent: only the time today, otherwise the date with it ("12 Dec, 7:45 PM"). */
export function messageTime(iso: string, locale: Locale, now = new Date()): string {
  const time = formatTime(iso, locale);
  return dayOf(new Date(iso)) === dayOf(now) ? time : `${formatDate(iso, locale)}, ${time}`;
}

/** The same for a list of chats, where there is room for one of the two. */
export const lastMessageTime = (iso: string, locale: Locale, now = new Date()): string =>
  dayOf(new Date(iso)) === dayOf(now) ? formatTime(iso, locale) : formatDate(iso, locale);

/** Is `version` older than `minimum` ("1.2.10")? Anything unreadable counts as new enough. */
export function olderThan(version: string, minimum: string): boolean {
  const parse = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [a, b] = [parse(version), parse(minimum)];
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i]! < b[i]!;
}
