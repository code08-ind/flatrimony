/**
 * The Rishta report's words (FR-DISC-04, 05): agreements ("Similar bedtimes"), the biggest gap's
 * attribute name and both members' values ("Love them" / "No pets"), in the viewer's language. The
 * wording stays neutral: a gap is a difference, never a judgement (docs/06 §8.6).
 */
import { t, type Locale, type MessageKey } from '@flatrimony/i18n';
import type { RishtaFacts } from '@flatrimony/matching';
import type { LifestyleAttribute, RishtaReport } from '@flatrimony/shared';

const ATTRIBUTE_NAME: Record<LifestyleAttribute, MessageKey> = {
  bedtime: 'profile.attributes.bedtime',
  wake_time: 'profile.attributes.wake_time',
  cleaning: 'profile.attributes.cleaning',
  smoking: 'profile.attributes.smoking',
  pets: 'profile.attributes.pets',
  food: 'profile.attributes.food',
  cooks_at_home: 'profile.attributes.cooks_at_home',
  drinking: 'profile.attributes.drinking',
  guests: 'profile.attributes.guests',
  parties: 'profile.attributes.parties',
  work_mode: 'profile.attributes.work_mode',
};

const agreeKey = (a: LifestyleAttribute) => `discover.rishta.agree.${a}` as MessageKey;

/** "23:00" → "11:00 PM" (en) or "11:00 pm" (hi): a time, not a judgement. */
function timeLabel(value: string, locale: Locale): string {
  const [h, m] = value.split(':').map(Number) as [number, number];
  return new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN-u-nu-latn' : 'en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(Date.UTC(2026, 0, 1, h, m));
}

/** A self-rated value as the app's own copy names it. */
export function valueLabel(attribute: LifestyleAttribute, value: string, locale: Locale): string {
  switch (attribute) {
    case 'bedtime':
    case 'wake_time':
      return timeLabel(value, locale);
    case 'pets':
      return t(locale, `onboarding.habits.${value === 'no' ? 'no_pets' : value}` as MessageKey);
    case 'cleaning':
    case 'smoking':
    case 'food':
      return t(locale, `onboarding.habits.${value}` as MessageKey);
    case 'cooks_at_home':
    case 'drinking':
    case 'guests':
    case 'parties':
    case 'work_mode':
      return t(locale, `profile.habitsMore.${value}` as MessageKey);
  }
}

/** The report the API returns: facts from packages/matching plus words. */
export function rishtaReport(facts: RishtaFacts, locale: Locale): RishtaReport {
  return {
    score: facts.score,
    agreements: facts.agreements.map((a) => ({
      attribute: a.attribute,
      label: t(locale, agreeKey(a.attribute)),
    })),
    ...(facts.biggestGap
      ? {
          biggestGap: {
            attribute: facts.biggestGap.attribute,
            label: t(locale, ATTRIBUTE_NAME[facts.biggestGap.attribute]),
            you: valueLabel(facts.biggestGap.attribute, facts.biggestGap.you, locale),
            them: valueLabel(facts.biggestGap.attribute, facts.biggestGap.them, locale),
          },
        }
      : {}),
    perAttribute: facts.perAttribute,
  };
}
