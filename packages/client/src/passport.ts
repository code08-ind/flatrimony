import type { MessageKey } from '@flatrimony/i18n';
import type { PassportSummary } from '@flatrimony/shared';

type T = (key: MessageKey, values?: Record<string, string | number>) => string;

/**
 * What profile detail shows of a member's Flatmate Passport (FR-PASS-01; docs/06 §8.6, §8.13):
 * the verification badges (identity, verified woman, work and college email), habits past flatmates
 * confirmed as "Tidy · 3", past stays and whether there are references. Until v1.1 (Passport:
 * stays and confirmations) the API sends none of the last three, so they read "None yet".
 */
export function passportFacts(p: PassportSummary, t: T) {
  const has = (type: PassportSummary['badges'][number]['type']) =>
    p.badges.some((b) => b.type === type);
  const none = t('discover.detail.passport.noneYet');
  return {
    identity: p.identityVerified
      ? t('discover.detail.passport.identityVerified')
      : t('discover.detail.passport.identityNot'),
    badges: [
      ...(has('female_verified') ? [t('discover.detail.passport.femaleVerified')] : []),
      ...(has('work_verified') ? [t('verification.email.verified.work')] : []),
      ...(has('student_verified') ? [t('verification.email.verified.college')] : []),
      ...(has('selfie_verified') ? [t('verification.selfie.badge')] : []),
    ],
    habits: p.habitConfirmations
      .filter((h) => h.confirmedBy > 0)
      .map((h) => `${h.label} · ${h.confirmedBy}`),
    pastStays:
      p.pastStays > 0 ? t('discover.detail.passport.pastStaysCount', { count: p.pastStays }) : none,
    references: p.hasReferences ? t('discover.detail.passport.referencesYes') : none,
  };
}

/** Languages offered in the profile editor (ISO 639-1); the API accepts any valid code. */
export const LANGUAGE_CODES = [
  'hi',
  'en',
  'pa',
  'bn',
  'ta',
  'te',
  'mr',
  'gu',
  'kn',
  'ml',
  'ur',
  'or',
] as const;

/** A language's name in the page's language, or its code for one the editor does not offer. */
export function languageName(t: (key: MessageKey) => string, code: string): string {
  return (LANGUAGE_CODES as readonly string[]).includes(code)
    ? t(`profile.languages.${code as (typeof LANGUAGE_CODES)[number]}`)
    : code.toUpperCase();
}
