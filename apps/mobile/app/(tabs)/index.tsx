import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  defaultMode,
  hintAction,
  modesFor,
  showMapToggle,
  type SwipeProblem,
  type SwipeTarget,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DeckCard, DiscoveryMode, EmptyHint, SwipeResponse } from '@flatrimony/shared';
import {
  commuteZoneStatus,
  dailyLikeLimit,
  fetchHints,
  takePendingLimit,
  takePendingMatch,
} from '../../src/discover/api';
import { DeckCardView } from '../../src/discover/DeckCardView';
import { DiscoverMap, mapAvailable } from '../../src/discover/DiscoverMap';
import { EmptyDeck, LimitSheet, MatchSheet, SuperLikeSheet } from '../../src/discover/Sheets';
import { Segmented } from '../../src/discover/Segmented';
import { DeckButtons, SwipeDeck, type SwipeDeckHandle } from '../../src/discover/SwipeDeck';
import { useDeck } from '../../src/discover/useDeck';
import { useMe } from '../../src/me';
import { saveMe } from '../../src/onboarding/save';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { SecondaryButton } from '../../src/ui/buttons';
import { CardsThree, ListBullets, MapTrifold } from '../../src/ui/icons';
import { Notice } from '../../src/ui/Notice';
import { Screen } from '../../src/ui/Screen';

type View_ = 'deck' | 'list' | 'map';

/**
 * Discover (T4.6; FR-DISC-01, 04, 06, 08, 11, 12; docs/06 §8.4; designs "Discover room card",
 * "Discover list view", "Empty deck", "It's a Rishta", "Like limit sheet"): the swipe deck or the
 * list (the same ranking), rooms or people for members looking for a room, people for owners.
 */
export default function DiscoverScreen() {
  const { t, locale } = useT();
  const { me, etag, set, refresh } = useMe();
  const modes = me ? modesFor(me.intent) : (['rooms'] as DiscoveryMode[]);
  const [mode, setMode] = useState<DiscoveryMode>(me ? defaultMode(me.intent) : 'rooms');
  const [chosenView, setView] = useState<View_>('deck');
  const [matched, setMatched] = useState<{ card: SwipeTarget; answer: SwipeResponse } | null>(null);
  /** The like limit sheet, opened once the limit the API enforces is known (FR-DISC-08). */
  const [likeLimit, setLikeLimit] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [hints, setHints] = useState<EmptyHint[] | null>(null);
  const [applying, setApplying] = useState(false);
  /** Move Pass (FR-PAY-01): super likes with a note, and undoing the last swipe. */
  const movePass = me?.entitlements.movePass.active ?? false;
  const [superLiking, setSuperLiking] = useState(false);
  const deckRef = useRef<SwipeDeckHandle>(null);
  // The map is for rooms: switching to people (or a build without a key) falls back to the deck.
  const view: View_ =
    chosenView === 'map' && !showMapToggle(mapAvailable, mode) ? 'deck' : chosenView;

  const handlers = useMemo(
    () => ({
      matched: (card: DeckCard, answer: SwipeResponse) => setMatched({ card, answer }),
      problem: (_card: DeckCard, problem: SwipeProblem) => {
        if (problem.kind === 'limit') void dailyLikeLimit().then(setLikeLimit);
        else if (problem.kind === 'verify') router.push('/profile/verify');
        else if (problem.kind === 'profile') router.push('/profile/biodata');
        else if (problem.kind === 'retry') setNotice({ tone: 'error', key: problem.message });
      },
    }),
    [],
  );
  const deck = useDeck(mode, locale, handlers);

  // Back from a profile (a like there), from verification or from editing preferences: drop the
  // cards answered there, show what happened, and pick up changes to the member's details.
  useFocusEffect(
    useCallback(() => {
      deck.dropAnswered();
      const made = takePendingMatch();
      if (made) setMatched(made);
      if (takePendingLimit()) void dailyLikeLimit().then(setLikeLimit);
      void refresh({ quiet: true });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // What the deck depends on (verification unlocks or removes gendered rooms, FR-DISC-12; the
  // preferences and habits decide the cards): when it changes, the deck starts again.
  const deckInputs = me
    ? JSON.stringify([
        me.isIdentityVerified,
        me.isPaused,
        me.preferences,
        me.lifestyle,
        me.importance,
        me.anchor,
      ])
    : '';
  const lastInputs = useRef(deckInputs);
  useEffect(() => {
    const before = lastInputs.current;
    lastInputs.current = deckInputs;
    // The first load of the member's details is not a change.
    if (before && before !== deckInputs) void deck.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckInputs]);

  const empty = deck.status === 'ready' && deck.cards.length === 0 && !deck.hasMore;

  // A new office's commute zone is drawn in the background (T2.9, the worker): until it is ready
  // the deck can be empty for that reason alone. Say so instead of "seen everyone", check every
  // 5 s (for up to 10 minutes) and build the deck again once the zone is there.
  const [zoneDrawing, setZoneDrawing] = useState(false);
  useEffect(() => {
    if (!empty) {
      setZoneDrawing(false);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let waited = false;
    const check = async () => {
      const status = await commuteZoneStatus();
      if (!live) return;
      if (status === 'computing' && tries++ < 120) {
        waited = true;
        setZoneDrawing(true);
        timer = setTimeout(() => void check(), 5000);
        return;
      }
      setZoneDrawing(false);
      if (waited && status === 'ready') void deck.reload();
    };
    void check();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empty, mode]);
  // Hints only when the deck is empty (FR-DISC-11).
  useFocusEffect(
    useCallback(() => {
      if (!empty) return;
      let live = true;
      void fetchHints(mode, locale).then((h) => live && setHints(h?.hints ?? []));
      return () => {
        live = false;
      };
    }, [empty, mode, locale]),
  );

  const onSwipe = (card: DeckCard, action: 'like' | 'pass') => {
    setNotice(null);
    void deck.swipe(card, action);
  };
  const open = (card: DeckCard) =>
    router.push({
      pathname: '/profiles/[id]',
      params: { id: card.person.id, ...(card.listing ? { listing: card.listing.id } : {}) },
    });

  const applyHint = async (hint: EmptyHint) => {
    const action = hintAction(hint, me?.preferences);
    if (action.kind === 'verify') return router.push('/profile/verify');
    if (action.kind === 'profile') return router.push('/profile/biodata');
    if (action.kind === 'areas') return router.push('/profile/edit-areas');
    if (action.kind !== 'preferences') return;
    setApplying(true);
    const saved = await saveMe(
      '/me/preferences',
      'PUT',
      action.preferences,
      etag ? { ifMatch: etag } : {},
    );
    setApplying(false);
    if (!saved.ok) {
      if (saved.status === 412) void refresh({ quiet: true });
      return setNotice({ tone: 'error', key: saved.error });
    }
    set(saved.me, saved.etag);
    setHints(null);
    setNotice({ tone: 'info', key: 'discover.empty.applied' });
    // The new preferences change deckInputs, which reloads the deck.
  };

  // One compact header (docs/06 §8.4): the title with the deck/list switch beside it, then
  // rooms/people for members who can see both. The cards get the screen.
  const title = (
    <View style={styles.titleRow}>
      <Text style={[textStyle('h1', locale), styles.flex]} accessibilityRole="header">
        {t('tabs.discover')}
      </Text>
      <Segmented
        label={t('discover.views.viewLabel')}
        locale={locale}
        iconOnly
        testID="discover-view"
        value={view}
        onChange={setView}
        segments={[
          {
            value: 'deck',
            label: t('discover.views.deck'),
            icon: (on) => (
              <CardsThree size={20} color={on ? theme.color.white : theme.color.text.secondary} />
            ),
          },
          {
            value: 'list',
            label: t('discover.views.list'),
            icon: (on) => (
              <ListBullets size={20} color={on ? theme.color.white : theme.color.text.secondary} />
            ),
          },
          // Only in Android builds made with a Maps key, and only for rooms (FR-DISC-01).
          ...(showMapToggle(mapAvailable, mode)
            ? [
                {
                  value: 'map' as const,
                  label: t('discover.views.map'),
                  icon: (on: boolean) => (
                    <MapTrifold
                      size={20}
                      color={on ? theme.color.white : theme.color.text.secondary}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    </View>
  );
  const header = (
    <View style={styles.header}>
      {modes.length > 1 ? (
        <Segmented
          label={t('discover.views.switchLabel')}
          locale={locale}
          stretch
          testID="discover-mode"
          value={mode}
          onChange={(m) => {
            setHints(null);
            setMode(m);
          }}
          segments={modes.map((m) => ({ value: m, label: t(`discover.views.${m}`) }))}
        />
      ) : null}
      {notice ? <Notice tone={notice.tone} locale={locale} message={t(notice.key)} /> : null}
    </View>
  );

  let body: React.ReactNode;
  if (deck.status === 'loading' && deck.cards.length === 0)
    body = (
      <ActivityIndicator
        color={theme.color.brand.primary}
        accessibilityLabel={t('state.loading')}
      />
    );
  else if (deck.status === 'error')
    body = (
      <View style={styles.centered}>
        <Notice tone="error" locale={locale} message={t(deck.error ?? 'discover.errors.load')} />
        <SecondaryButton
          label={t('discover.errors.retry')}
          onPress={() => void deck.reload()}
          locale={locale}
          trailingArrow={false}
        />
      </View>
    );
  else if (empty)
    body = zoneDrawing ? (
      <View style={styles.centered} testID="deck-zone-drawing">
        <ActivityIndicator color={theme.color.brand.primary} />
        <Text style={[textStyle('h2', locale), styles.center]} accessibilityRole="header">
          {t('discover.empty.zoneTitle')}
        </Text>
        <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
          {t('discover.empty.zoneBody')}
        </Text>
      </View>
    ) : (
      <EmptyDeck hints={hints} busy={applying} onHint={(h) => void applyHint(h)} />
    );
  else if (view === 'deck')
    body = (
      <SwipeDeck
        ref={deckRef}
        cards={deck.cards}
        onSwipe={onSwipe}
        onOpen={open}
        onVerify={() => router.push('/profile/verify')}
      />
    );
  else body = null;

  return (
    <>
      {view === 'map' ? (
        // A map cannot sit inside a scrolling Screen (its drags would fight the scroll).
        <SafeAreaView style={styles.list} edges={['top']}>
          <View style={styles.mapScreen}>
            {title}
            {header}
            <DiscoverMap
              onOpen={(pin) =>
                router.push({
                  pathname: '/profiles/[id]',
                  params: { id: pin.ownerId, listing: pin.listingId },
                })
              }
            />
          </View>
        </SafeAreaView>
      ) : view === 'list' && !empty && deck.status === 'ready' ? (
        // Below the status bar like every Screen: on Android (edge to edge) the header with the
        // deck/list switch would otherwise sit under it, out of reach.
        <SafeAreaView style={styles.list} edges={['top']}>
          <FlatList
            style={styles.flex}
            contentContainerStyle={styles.listContent}
            data={deck.cards}
            keyExtractor={(c) => `${c.person.id}|${c.listing?.id ?? ''}`}
            ListHeaderComponent={
              <View style={styles.header}>
                {title}
                {header}
              </View>
            }
            renderItem={({ item }) => (
              <DeckCardView
                card={item}
                compact
                onOpen={() => open(item)}
                onVerify={() => router.push('/profile/verify')}
              />
            )}
            onEndReached={deck.loadMore}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              deck.hasMore ? (
                <ActivityIndicator
                  color={theme.color.brand.primary}
                  accessibilityLabel={t('state.loading')}
                />
              ) : undefined
            }
            testID="discover-list"
          />
        </SafeAreaView>
      ) : (
        <Screen
          footer={
            view === 'deck' && deck.status === 'ready' && deck.cards.length > 0 ? (
              <DeckButtons
                card={deck.cards[0]}
                onAnswer={(a) => deckRef.current?.answer(a)}
                movePass={movePass}
                onSuperLike={() => setSuperLiking(true)}
                onRewind={() =>
                  void deck
                    .rewind()
                    .then(
                      (ok) => !ok && setNotice({ tone: 'info', key: 'discover.rewind.nothing' }),
                    )
                }
              />
            ) : undefined
          }
        >
          {title}
          {header}
          {body}
        </Screen>
      )}
      <MatchSheet
        card={matched?.card ?? null}
        answer={matched?.answer ?? null}
        verified={me?.isIdentityVerified ?? false}
        onClose={() => setMatched(null)}
        onVerify={() => {
          setMatched(null);
          router.push('/profile/verify');
        }}
        onSayHi={() => {
          const matchId = matched?.answer.match?.id;
          setMatched(null);
          if (matchId) router.push({ pathname: '/chat/[matchId]', params: { matchId } });
          else router.push('/rishtas');
        }}
      />
      <SuperLikeSheet
        open={superLiking}
        name={deck.cards[0]?.person.displayName ?? ''}
        onClose={() => setSuperLiking(false)}
        onSend={(note) => {
          setSuperLiking(false);
          const card = deck.cards[0];
          if (card) {
            setNotice(null);
            void deck.swipe(card, 'super_like', note);
          }
        }}
      />
      <LimitSheet
        onMovePass={() => {
          setLikeLimit(null);
          router.push('/profile/move-pass');
        }}
        open={likeLimit !== null}
        limit={likeLimit ?? 0}
        onClose={() => setLikeLimit(null)}
        onBiodata={() => {
          setLikeLimit(null);
          router.push('/profile/biodata');
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: { gap: theme.space['3'] },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  flex: { flex: 1 },
  centered: { gap: theme.space['3'] },
  center: { textAlign: 'center' },
  muted: { color: theme.color.text.secondary },
  list: { flex: 1, backgroundColor: theme.color.bg.app },
  mapScreen: {
    flex: 1,
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingTop: theme.space['4'],
    paddingBottom: theme.layout.dockReserve,
    gap: theme.space['3'],
  },
  listContent: {
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingTop: theme.space['4'],
    paddingBottom: theme.layout.dockReserve,
    gap: theme.space['4'],
  },
});
