/**
 * Notifications in the app (T5.7; FR-NOTIF-01..03; docs/05 §10): where a notification opens, the
 * tab badge, and the quiet-hours time picker's steps. The API and the worker decide the rest.
 */

/** The app screen a notification's deep link opens (unknown links open the centre). */
export function routeFor(
  deepLink: string | null | undefined,
):
  | { pathname: '/chat/[matchId]'; params: { matchId: string } }
  | '/profile/safety'
  | '/my-flat'
  | '/rishtas'
  | '/profile/privacy'
  | '/profile/notifications'
  | '/profile/stay'
  | '/profile/review'
  | '/ghar'
  | '/ghar/chat'
  | '/profile/move-pass'
  | '/profile/verify' {
  const m = /^flatrimony:\/\/matches\/([0-9a-f-]{36})$/i.exec(deepLink ?? '');
  if (m) return { pathname: '/chat/[matchId]', params: { matchId: m[1]!.toLowerCase() } };
  if (deepLink === 'flatrimony://safety') return '/profile/safety';
  if (deepLink === 'flatrimony://verify') return '/profile/verify';
  if (deepLink === 'flatrimony://my-flat') return '/my-flat';
  if (deepLink === 'flatrimony://rishtas') return '/rishtas';
  if (deepLink === 'flatrimony://privacy') return '/profile/privacy';
  if (deepLink === 'flatrimony://stay') return '/profile/stay';
  if (deepLink === 'flatrimony://review') return '/profile/review';
  if (deepLink === 'flatrimony://ghar') return '/ghar';
  if (deepLink === 'flatrimony://ghar/chat') return '/ghar/chat';
  if (deepLink === 'flatrimony://move-pass') return '/profile/move-pass';
  return '/profile/notifications';
}

/** The tab badge: nothing at 0, the count up to 99, then "99+". */
export const badgeText = (unread: number): string | undefined =>
  unread <= 0 ? undefined : unread > 99 ? '99+' : String(unread);

/** Moves "HH:MM" by `minutes` (30-minute steps in the picker), wrapping round midnight. */
export function stepClock(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
