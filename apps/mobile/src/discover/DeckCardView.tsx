import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatINR, type Locale } from '@flatrimony/i18n';
import type { DeckCard } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { LockSimple, MapPin, SealCheck, ShieldCheck, VideoCamera } from '../ui/icons';
import { PrimaryButton } from '../ui/buttons';

/**
 * One card (FR-DISC-04; designs "Discover room card", "Discover locked room"): photo, name and age,
 * badges, match %, the room's area and all-in cost or the person's budget, and the top shared
 * habits. Women-only members are marked only for those allowed to see them (the API decides).
 */
export function DeckCardView({
  card,
  onOpen,
  onVerify,
  compact = false,
}: {
  card: DeckCard;
  onOpen?: () => void;
  onVerify?: () => void;
  /** The list view's smaller card. */
  compact?: boolean;
}) {
  const { t, locale } = useT();
  const { person, listing } = card;
  const photo = listing?.coverPhotoUrl ?? person.photos[0]?.url ?? null;
  const verified = person.badges.some((b) => b.type === 'identity_verified');
  const name =
    person.age !== null
      ? t('discover.card.nameAge', { name: person.displayName, age: person.age })
      : person.displayName;

  return (
    <View style={[styles.card, compact && styles.cardCompact]} testID={`deck-card-${person.id}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('discover.card.openDetails', { name: person.displayName })}, ${t('discover.card.match', { score: card.rishta.score })}`}
        onPress={onOpen}
        style={[styles.photo, compact && styles.photoCompact]}
      >
        {photo ? (
          <Image
            source={{ uri: photo }}
            style={StyleSheet.absoluteFill}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.noPhoto]}>
            <Text style={[textStyle('display', locale), styles.initial]}>
              {person.displayName.slice(0, 1)}
            </Text>
          </View>
        )}
        <View style={styles.topRow}>
          {person.category === 'women_only' ? (
            <View style={styles.badge}>
              <ShieldCheck size={16} color={theme.color.text.primary} weight="fill" />
              <Text style={[textStyle('label', locale), styles.badgeText]}>
                {t('discover.card.womenOnly')}
              </Text>
            </View>
          ) : (
            <View />
          )}
          <View
            style={styles.score}
            accessibilityLabel={t('discover.card.match', { score: card.rishta.score })}
          >
            <Text style={[textStyle('label', locale), styles.scoreText]}>
              {t('discover.card.match', { score: card.rishta.score })}
            </Text>
          </View>
        </View>
      </Pressable>

      <View style={styles.body}>
        <View style={styles.nameRow}>
          <Text
            style={[textStyle(compact ? 'h3' : 'h2', locale), styles.primary]}
            accessibilityRole="header"
            aria-level={2}
          >
            {name}
          </Text>
          {verified ? (
            <View accessible accessibilityLabel={t('discover.card.verified')}>
              <SealCheck size={20} color={theme.semantic.status.verified.fg} weight="fill" />
            </View>
          ) : null}
        </View>
        {listing ? (
          <>
            <View style={styles.line}>
              <MapPin size={16} color={theme.color.text.secondary} />
              <Text style={[textStyle('body', locale), styles.muted]} numberOfLines={1}>
                {t('discover.card.roomIn', { bhk: listing.bhk, area: listing.area.name })}
              </Text>
            </View>
            <View style={styles.line}>
              <Text style={[textStyle('h3', locale), styles.primary]}>
                {t('discover.card.allIn', {
                  amount: formatINR(listing.trueMonthlyPerPersonInr, locale),
                })}
              </Text>
              <View style={styles.chip}>
                <Text style={[textStyle('caption', locale), styles.primary]}>
                  {t('discover.card.zeroBrokerage')}
                </Text>
              </View>
            </View>
          </>
        ) : (
          <Text style={[textStyle('body', locale), styles.muted]}>
            {t('discover.card.budget', {
              min: formatINR(person.budget.minInr, locale),
              max: formatINR(person.budget.maxInr, locale),
            })}
          </Text>
        )}
        {card.sharedHabits.length > 0 ? (
          <View style={styles.habits}>
            {/* The top two; profile detail shows the full Rishta report. */}
            {card.sharedHabits.slice(0, 2).map((h) => (
              <View key={h} style={styles.habit}>
                <Text style={[textStyle('caption', locale), styles.primary]}>{h}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {listing?.hasWalkthroughVideo && !compact ? (
          <View style={styles.line}>
            <VideoCamera size={16} color={theme.color.text.secondary} />
            <Text style={[textStyle('caption', locale), styles.muted]}>
              {t('discover.card.walkthrough')}
            </Text>
          </View>
        ) : null}
        {card.locked ? <LockedNotice locale={locale} onVerify={onVerify} /> : null}
      </View>
    </View>
  );
}

function LockedNotice({
  locale,
  onVerify,
}: {
  locale: Locale;
  onVerify?: (() => void) | undefined;
}) {
  const { t } = useT();
  return (
    <View style={styles.locked} testID="deck-card-locked">
      <View style={styles.line}>
        <LockSimple size={18} color={theme.color.text.primary} weight="fill" />
        <Text style={[textStyle('label', locale), styles.primary, { flex: 1 }]}>
          {t('discover.locked.title')}
        </Text>
      </View>
      <Text style={[textStyle('caption', locale), styles.muted]}>{t('discover.locked.body')}</Text>
      {onVerify ? (
        <PrimaryButton
          testID="deck-card-verify"
          label={t('discover.locked.action')}
          onPress={onVerify}
          locale={locale}
          trailingArrow={false}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    ...theme.elevation['1'],
  },
  cardCompact: { flexDirection: 'column' },
  photo: { aspectRatio: 16 / 9, width: '100%', justifyContent: 'flex-start' },
  photoCompact: { aspectRatio: 16 / 9 },
  noPhoto: {
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initial: { color: theme.color.brand.primary },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: theme.space['3'],
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['1'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  badgeText: { color: theme.color.text.primary },
  score: {
    backgroundColor: theme.semantic.match.score.bg,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  scoreText: { color: theme.semantic.match.score.fg },
  body: { padding: theme.layout.cardPadding, gap: theme.space['2'] },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'], flexWrap: 'wrap' },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  chip: {
    backgroundColor: theme.color.brand.primarySubtle,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['2'],
    paddingVertical: 2,
  },
  habits: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  habit: {
    borderWidth: 1,
    borderColor: theme.color.border.default,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  locked: {
    gap: theme.space['2'],
    padding: theme.space['3'],
    borderRadius: theme.radius.md,
    backgroundColor: theme.semantic.status.pending.bg,
  },
});
