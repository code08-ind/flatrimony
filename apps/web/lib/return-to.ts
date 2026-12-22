/**
 * Where to go after signing in: a page of our own under a language, or null. Checked on the way in
 * and on the way out, since `?next=` can be typed by anyone: never another site, and never
 * the sign-in or onboarding pages (a loop).
 */
export function returnTo(next: string | null | undefined): string | null {
  if (!next || next.length > 500 || !/^\/(en|hi)\/[a-z]/.test(next)) return null;
  if (/[\\\s]|\/\//.test(next.split('?')[0]!)) return null;
  return /^\/(en|hi)\/(sign-in|onboarding)\b/.test(next) ? null : next;
}

export const signInPath = (locale: string, page?: string | null) => {
  const next = returnTo(page);
  return `/${locale}/sign-in${next ? `?next=${encodeURIComponent(next)}` : ''}`;
};
