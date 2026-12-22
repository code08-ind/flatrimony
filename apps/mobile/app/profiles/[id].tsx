import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { formatDate, formatINR, formatTimeOfDay, type MessageKey } from '@flatrimony/i18n';
import type { SwipeTarget } from '@flatrimony/client';
import type { Lifestyle, ProfileDetail } from '@flatrimony/shared';
import {
  fetchProfile,
  markAnswered,
  rememberedCard,
  sendSwipe,
  setPendingLimit,
  setPendingMatch,
} from '../../src/discover/api';
import { WalkthroughVideo } from '../../src/discover/WalkthroughVideo';
import { RoundButton } from '../../src/discover/RoundButton';
import { passportFacts } from '../../src/discover/passport';
import { ChatActions } from '../../src/moderation/ChatActions';
import { languageName } from '../../src/profile/logic';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { BackButton, SecondaryButton } from '../../src/ui/buttons';
import { Heart, SealCheck, X } from '../../src/ui/icons';
import { Notice } from '../../src/ui/Notice';
import { Screen } from '../../src/ui/Screen';
import { useSecureScreen } from '../../src/ui/useSecureScreen';

/**
 * A member's profile and room (FR-DISC-05; design "Room detail · Rishta report"): photos, the Rishta
 * report (score, what you agree on, the biggest difference, neutrally), habits, the room's costs and
 * details, and like or pass. 404 (not visible to the caller) says the profile is not available.
 */
export default function ProfileDetailScreen() {
  const { t, locale } = useT();
  // Screenshots off on other members' profiles (FR-CHAT-08).
  useSecureScreen();
  const params = useLocalSearchParams<{ id: string; listing?: string; match?: string }>();
  // Opened from a chat: already a match, so nothing to like or pass.
  const matched = !!params.match;
  const backLabel = t(matched ? 'chat.back' : 'discover.detail.back');
  const [attempt, setAttempt] = useState(0);
  const card = rememberedCard(params.id, params.listing);
  const [detail, setDetail] = useState<ProfileDetail | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'gone' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  useEffect(() => {
    let live = true;
    void fetchProfile(params.id, locale, params.listing).then((res) => {
      if (!live) return;
      if (res.ok) {
        setDetail(res.detail);
        setStatus('ready');
      } else setStatus(res.status === 404 ? 'gone' : 'error');
    });
    return () => {
      live = false;
    };
  }, [params.id, params.listing, locale, attempt]);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  // A member opened by link (no remembered card) can still be liked or passed: the API checks the
  // person is in the caller's deck. A room opened by link comes with the profile, while it is live.
  const room = detail?.room;
  const target: SwipeTarget | undefined = matched
    ? undefined
    : (card ??
      (detail && (!params.listing || room)
        ? {
            person: { id: params.id, displayName: detail.profile.displayName },
            ...(room ? { listing: room.listing } : {}),
          }
        : undefined));

  const answer = async (action: 'like' | 'pass') => {
    if (!target) return;
    if (action === 'like' && target.locked) return router.push('/profile/verify');
    setBusy(true);
    setError(null);
    const res = await sendSwipe(target, action, locale);
    setBusy(false);
    if (res.ok || res.problem.kind === 'skip') {
      markAnswered(target);
      if (res.ok && res.answer.matched) setPendingMatch(target, res.answer);
      return close();
    }
    if (res.problem.kind === 'verify') return router.push('/profile/verify');
    if (res.problem.kind === 'profile') return router.push('/profile/biodata');
    // FR-DISC-08: the deck shows the like limit sheet when it is back in front.
    if (res.problem.kind === 'limit') {
      setPendingLimit();
      return close();
    }
    setError(res.problem.message);
  };

  if (status === 'loading')
    return (
      <Screen>
        <ActivityIndicator
          color={theme.color.brand.primary}
          accessibilityLabel={t('state.loading')}
        />
      </Screen>
    );
  if (status !== 'ready' || !detail)
    return (
      <Screen>
        <BackButton label={backLabel} onPress={close} />
        <Notice
          tone={status === 'gone' ? 'info' : 'error'}
          locale={locale}
          message={t(
            status === 'gone' ? 'discover.detail.notFound' : 'discover.errors.loadProfile',
          )}
        />
        {status === 'error' ? (
          <SecondaryButton
            label={t('common.retry')}
            onPress={() => {
              setStatus('loading');
              setAttempt((a) => a + 1);
            }}
            locale={locale}
            trailingArrow={false}
          />
        ) : null}
      </Screen>
    );

  const { profile, rishta } = detail;
  const listing = room?.listing ?? card?.listing;
  const roomPhotos = room?.photoUrls.length
    ? room.photoUrls
    : listing?.coverPhotoUrl
      ? [listing.coverPhotoUrl]
      : [];
  const photos = [...roomPhotos, ...profile.photos.map((p) => p.url)];
  const verified = profile.badges.some((b) => b.type === 'identity_verified');
  const habits: [MessageKey, string | undefined][] = [
    ['profile.attributes.bedtime', timeOfDay(profile.lifestyle.bedtime, locale)],
    ['profile.attributes.wake_time', timeOfDay(profile.lifestyle.wakeTime, locale)],
    ['profile.attributes.cleaning', habitLabel(t, 'cleaning', profile.lifestyle.cleaning)],
    ['profile.attributes.smoking', habitLabel(t, 'smoking', profile.lifestyle.smoking)],
    ['profile.attributes.pets', habitLabel(t, 'pets', profile.lifestyle.pets)],
    ['profile.attributes.food', habitLabel(t, 'food', profile.lifestyle.food)],
  ];

  return (
    <Screen
      footer={
        target ? (
          <View style={styles.actions}>
            {error ? <Notice tone="error" locale={locale} message={t(error)} /> : null}
            <View style={styles.buttons}>
              <RoundButton
                testID="detail-pass"
                label={t('discover.actions.passLabel', { name: profile.displayName })}
                onPress={() => void answer('pass')}
                disabled={busy}
                icon={<X size={30} color={theme.semantic.match.pass} weight="bold" />}
              />
              <RoundButton
                testID="detail-like"
                label={t('discover.actions.likeLabel', { name: profile.displayName })}
                onPress={() => void answer('like')}
                disabled={busy}
                large
                icon={<Heart size={36} color={theme.semantic.match.like} weight="fill" />}
              />
            </View>
          </View>
        ) : undefined
      }
    >
      <View style={styles.top}>
        <BackButton label={backLabel} onPress={close} />
        <ChatActions
          matchId={params.match}
          otherId={params.id}
          name={profile.displayName}
          listingId={listing?.id}
          open={false}
          onEnded={() => router.replace(matched ? '/rishtas' : '/')}
        />
      </View>
      {photos.length ? (
        <ScrollView
          horizontal
          pagingEnabled
          style={styles.gallery}
          showsHorizontalScrollIndicator={false}
        >
          {photos.map((uri, i) => (
            <Image
              key={uri}
              source={{ uri }}
              style={styles.photo}
              accessibilityIgnoresInvertColors
              accessible
              accessibilityRole="image"
              accessibilityLabel={t('discover.detail.photoOf', {
                number: i + 1,
                total: photos.length,
                name: profile.displayName,
              })}
            />
          ))}
        </ScrollView>
      ) : null}
      {params.listing && !listing ? (
        <Notice tone="info" locale={locale} message={t('discover.detail.roomGone')} />
      ) : null}
      <View style={styles.nameRow}>
        <Text style={textStyle('display', locale)} accessibilityRole="header" testID="detail-name">
          {profile.age !== null
            ? t('discover.card.nameAge', { name: profile.displayName, age: profile.age })
            : profile.displayName}
        </Text>
        {verified ? (
          <SealCheck size={24} color={theme.semantic.status.verified.fg} weight="fill" />
        ) : null}
      </View>

      <View style={styles.card} testID="detail-rishta">
        <View style={styles.scoreRow}>
          <Text style={[textStyle('h2', locale), styles.primary]}>
            {t('discover.detail.rishta')}
          </Text>
          <View style={styles.score}>
            <Text style={[textStyle('label', locale), { color: theme.semantic.match.score.fg }]}>
              {t('discover.card.match', { score: rishta.score })}
            </Text>
          </View>
        </View>
        {rishta.agreements.length ? (
          <>
            <Text style={[textStyle('label', locale), styles.muted]}>
              {t('discover.detail.agreements')}
            </Text>
            {rishta.agreements.map((a) => (
              <Text key={a.attribute} style={[textStyle('body', locale), styles.primary]}>
                ✓ {a.label}
              </Text>
            ))}
          </>
        ) : null}
        {rishta.biggestGap ? (
          <>
            <Text style={[textStyle('label', locale), styles.muted]}>
              {t('discover.detail.gap')}
            </Text>
            <Text style={[textStyle('body', locale), styles.primary]}>
              {t('discover.detail.gapLine', {
                label: rishta.biggestGap.label,
                you: rishta.biggestGap.you,
                name: profile.displayName,
                them: rishta.biggestGap.them,
              })}
            </Text>
          </>
        ) : null}
      </View>

      {listing ? (
        <View style={styles.card} testID="detail-room">
          <Text style={[textStyle('h2', locale), styles.primary]}>{t('discover.detail.room')}</Text>
          <Text style={[textStyle('h3', locale), styles.primary]}>{listing.title}</Text>
          {room?.videoUrl ? <WalkthroughVideo uri={room.videoUrl} /> : null}
          <Fact
            label={t('discover.detail.allIn')}
            value={formatINR(listing.trueMonthlyPerPersonInr, locale)}
          />
          <Fact
            label={t('discover.detail.rent')}
            value={formatINR(listing.rentPerPersonInr, locale)}
          />
          <Fact
            label={t('discover.detail.deposit')}
            value={formatINR(listing.depositPerPersonInr, locale)}
          />
          <Fact
            label={t('discover.detail.available')}
            value={formatDate(listing.availableFrom, locale)}
          />
          <Text style={[textStyle('body', locale), styles.muted]}>
            {t('discover.detail.flatmates', {
              current: listing.currentFlatmates,
              total: listing.totalFlatmates,
            })}{' '}
            · {t('discover.detail.lease', { months: listing.minLeaseMonths })}
          </Text>
          <Text style={[textStyle('caption', locale), styles.muted]}>
            {t('discover.card.zeroBrokerage')}
          </Text>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={[textStyle('h2', locale), styles.primary]}>{t('discover.detail.habits')}</Text>
        {habits.map(([key, value]) =>
          value ? <Fact key={key} label={t(key)} value={value} /> : null,
        )}
      </View>

      {profile.bio ? (
        <View style={styles.card}>
          <Text style={[textStyle('h2', locale), styles.primary]}>
            {t('discover.detail.about')}
          </Text>
          <Text style={[textStyle('body', locale), styles.primary]}>{profile.bio}</Text>
        </View>
      ) : null}
      {profile.languages.length ? (
        <View style={styles.card} testID="detail-languages">
          <Text style={[textStyle('h2', locale), styles.primary]}>
            {t('discover.detail.languages')}
          </Text>
          <Text style={[textStyle('body', locale), styles.primary]}>
            {profile.languages.map((l) => languageName(t, l)).join(' · ')}
          </Text>
        </View>
      ) : null}

      <Passport passport={profile.passport} />
      {detail?.references?.length ? <References items={detail.references} /> : null}
      {!target ? (
        <SecondaryButton label={backLabel} onPress={close} locale={locale} trailingArrow={false} />
      ) : null}
    </Screen>
  );
}

/** "11:00 PM", as everywhere else; the answer as it is if it is not a time. */
function timeOfDay(value: string | undefined, locale: 'en' | 'hi') {
  return value && /^\d\d:\d\d$/.test(value) ? formatTimeOfDay(value, locale) : value;
}

function habitLabel(
  t: ReturnType<typeof useT>['t'],
  attribute: 'cleaning' | 'smoking' | 'pets' | 'food',
  value: Lifestyle[typeof attribute],
): string {
  if (attribute === 'pets' && value === 'no') return t('onboarding.habits.no_pets');
  return t(`onboarding.habits.${value}` as MessageKey);
}

/**
 * Flatmate Passport (FR-PASS-01; docs/06 §8.6, §8.13): identity status, every badge (a verified
 * woman included), member since, and the v1.1 parts (confirmed habits, past stays, references),
 * which read "None yet" until stays arrive. Plain and calm, like the other serious screens.
 */
/** References past flatmates wrote (FR-PASS-05): only for an open match, after the reveal. */
function References({ items }: { items: NonNullable<ProfileDetail['references']> }) {
  const { t, locale } = useT();
  return (
    <View style={styles.card} testID="detail-references">
      <Text style={[textStyle('h2', locale), styles.primary]} accessibilityRole="header">
        {t('discover.detail.passport.referencesTitle')}
      </Text>
      {items.map((r) => (
        <View key={r.id} style={{ gap: theme.space['1'] }}>
          <Text style={[textStyle('body', locale), styles.primary]}>{r.body}</Text>
          <Text style={[textStyle('caption', locale), styles.muted]}>
            {t('discover.detail.passport.referenceOn', {
              date: formatDate(`${r.writtenOn}T06:30:00Z`, locale),
            })}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Passport({ passport }: { passport: ProfileDetail['profile']['passport'] }) {
  const { t, locale } = useT();
  const facts = passportFacts(passport, t);
  const since = new Intl.DateTimeFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${passport.memberSince}T00:00:00Z`));
  return (
    <View style={styles.card} testID="detail-passport">
      <Text style={[textStyle('h2', locale), styles.primary]} accessibilityRole="header">
        {t('discover.detail.passport.title')}
      </Text>
      <View style={styles.fact}>
        <Text style={[textStyle('body', locale), styles.muted]}>
          {t('discover.detail.passport.identity')}
        </Text>
        <View style={styles.status}>
          {passport.identityVerified ? (
            <SealCheck size={18} color={theme.semantic.status.verified.fg} weight="fill" />
          ) : null}
          <Text style={[textStyle('label', locale), styles.primary]}>{facts.identity}</Text>
        </View>
      </View>
      {facts.badges.length ? (
        <Fact label={t('discover.detail.passport.badges')} value={facts.badges.join(' · ')} />
      ) : null}
      <Fact label={t('discover.detail.passport.memberSince')} value={since} />
      <Fact label={t('discover.detail.passport.pastStays')} value={facts.pastStays} />
      <Fact label={t('discover.detail.passport.references')} value={facts.references} />
      <Text style={[textStyle('body', locale), styles.muted]}>
        {t('discover.detail.passport.habits')}
      </Text>
      {facts.habits.length ? (
        <View style={styles.chips} testID="passport-habits">
          {facts.habits.map((h) => (
            <View key={h} style={styles.chip}>
              <Text style={[textStyle('label', locale), styles.primary]}>{h}</Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={[textStyle('label', locale), styles.primary]}>
          {t('discover.detail.passport.noneYet')}
        </Text>
      )}
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  const { locale } = useT();
  return (
    <View style={styles.fact}>
      <Text style={[textStyle('body', locale), styles.muted]}>{label}</Text>
      <Text style={[textStyle('label', locale), styles.primary]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  gallery: { borderRadius: theme.radius.lg },
  photo: {
    width: 320,
    aspectRatio: 4 / 3,
    borderRadius: theme.radius.lg,
    marginRight: theme.space['2'],
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['2'],
    ...theme.elevation['1'],
  },
  scoreRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  score: {
    backgroundColor: theme.semantic.match.score.bg,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  fact: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space['3'] },
  status: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  chip: {
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  actions: { gap: theme.space['2'] },
  buttons: { flexDirection: 'row', justifyContent: 'center', gap: theme.space['6'] },
});
