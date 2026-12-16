'use client';

import Link from 'next/link';
import { formatINR } from '@flatrimony/i18n';
import type { DeckCard as Card } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';

/** Where a card's profile opens: the person, and the room when the card is one. */
export const profileHref = (locale: string, card: Card) =>
  `/${locale}/profiles/${card.person.id}${card.listing ? `?listing=${card.listing.id}` : ''}`;

/**
 * One card (FR-DISC-04; designs W02 "Discover", "Discover locked room"): photo, name and age,
 * badges, match %, the room's area and all-in cost or the person's budget, and the top shared
 * habits. Women-only members are marked only for those allowed to see them (the API decides).
 */
export function DeckCard({
  card,
  compact = false,
  onVerify,
}: {
  card: Card;
  compact?: boolean;
  onVerify?: () => void;
}) {
  const { t, locale } = useT();
  const { person, listing } = card;
  const photo = listing?.coverPhotoUrl ?? person.photos[0]?.url ?? null;
  const verified = person.badges.some((b) => b.type === 'identity_verified');
  const name =
    person.age !== null
      ? t('discover.card.nameAge', { name: person.displayName, age: person.age })
      : person.displayName;
  const score = t('discover.card.match', { score: card.rishta.score });
  const Heading = compact ? 'h3' : 'h2';

  return (
    <article
      className={compact ? 'deck-card deck-card-compact' : 'deck-card'}
      data-testid={`deck-card-${person.id}`}
      aria-label={name}
    >
      <div className="deck-photo">
        {photo ? (
          // Signed storage URLs: next/image would proxy (and cache) other members' photos.
          <img src={photo} alt="" />
        ) : (
          <span className="deck-initial" aria-hidden="true">
            {person.displayName.slice(0, 1)}
          </span>
        )}
        <div className="deck-top">
          {person.category === 'women_only' ? (
            <span className="pill pill-surface">{t('discover.card.womenOnly')}</span>
          ) : (
            <span />
          )}
          <span className="pill pill-score">{score}</span>
        </div>
      </div>
      <div className="deck-body">
        <div className="deck-name">
          <Heading>
            <Link href={profileHref(locale, card)} className="deck-open">
              {name}
              <span className="visually-hidden">
                {' '}
                ({t('discover.card.openDetails', { name: person.displayName })})
              </span>
            </Link>
          </Heading>
          {verified ? (
            <span className="verified" title={t('discover.card.verified')}>
              <span aria-hidden="true">✓</span>
              <span className="visually-hidden">{t('discover.card.verified')}</span>
            </span>
          ) : null}
        </div>
        {listing ? (
          <>
            <p className="muted">
              {t('discover.card.roomIn', { bhk: listing.bhk, area: listing.area.name })}
            </p>
            <p className="deck-cost">
              <strong>
                {t('discover.card.allIn', {
                  amount: formatINR(listing.trueMonthlyPerPersonInr, locale),
                })}
              </strong>
              <span className="pill pill-subtle">{t('discover.card.zeroBrokerage')}</span>
            </p>
          </>
        ) : (
          <p className="muted">
            {t('discover.card.budget', {
              min: formatINR(person.budget.minInr, locale),
              max: formatINR(person.budget.maxInr, locale),
            })}
          </p>
        )}
        {card.sharedHabits.length > 0 ? (
          <ul className="habit-chips">
            {card.sharedHabits.slice(0, 2).map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        ) : null}
        {listing?.hasWalkthroughVideo && !compact ? (
          <p className="muted small">{t('discover.card.walkthrough')}</p>
        ) : null}
        {card.locked ? (
          <div className="locked" data-testid="deck-card-locked">
            <p className="locked-title">{t('discover.locked.title')}</p>
            <p className="muted small">{t('discover.locked.body')}</p>
            {onVerify ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onVerify}
                data-testid="deck-card-verify"
              >
                {t('discover.locked.action')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
