import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { defaultMode, hintAction, modesFor, type SwipeProblem } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DeckCard, DiscoveryMode, EmptyHint, SwipeResponse } from '@flatrimony/shared';
import { dailyLikeLimit, fetchHints, takePendingMatch } from '../../src/discover/api';
import { DeckCardView } from '../../src/discover/DeckCardView';
import { EmptyDeck, LimitSheet, MatchSheet } from '../../src/discover/Sheets';
import { DeckButtons, SwipeDeck, type SwipeDeckHandle } from '../../src/discover/SwipeDeck';
import { useDeck } from '../../src/discover/useDeck';
import { useMe } from '../../src/me';
import { saveMe } from '../../src/onboarding/save';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { SecondaryButton } from '../../src/ui/buttons';
import { ChoiceChip } from '../../src/ui/onboarding';
import { Notice } from '../../src/ui/Notice';
import { Screen } from '../../src/ui/Screen';

type View_ = 'deck' | 'list';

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
  const [view, setView] = useState<View_>('deck');
  const [matched, setMatched] = useState<{ card: DeckCard; answer: SwipeResponse } | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  const [likeLimit, setLikeLimit] = useState(50);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [hints, setHints] = useState<EmptyHint[] | null>(null);
  const [applying, setApplying] = useState(false);
  const deckRef = useRef<SwipeDeckHandle>(null);

  const handlers = useMemo(
    () => ({
      matched: (card: DeckCard, answer: SwipeResponse) => setMatched({ card, answer }),
      problem: (_card: DeckCard, problem: SwipeProblem) => {
        if (problem.kind === 'limit') {
          setLimitOpen(true);
          void dailyLikeLimit().then(setLikeLimit);
        } else if (problem.kind === 'verify') router.push('/profile/verify');
        else if (problem.kind === 'retry') setNotice({ tone: 'error', key: problem.message });
      },
    }),
    [],
  );
  const deck = useDeck(mode, locale, handlers);

  // Back from a profile (a like there), from verification or from editing preferences.
  useFocusEffect(
    useCallback(() => {
      deck.dropAnswered();
      const made = takePendingMatch();
      if (made) setMatched(made);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const empty = deck.status === 'ready' && deck.cards.length === 0 && !deck.hasMore;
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
    void deck.reload();
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.toggles} accessibilityRole="radiogroup">
        {(['deck', 'list'] as const).map((v) => (
          <ChoiceChip
            key={v}
            label={t(`discover.views.${v}`)}
            selected={view === v}
            onPress={() => setView(v)}
            locale={locale}
          />
        ))}
      </View>
      {modes.length > 1 ? (
        <View style={styles.toggles} accessibilityLabel={t('discover.views.switchLabel')}>
          {modes.map((m) => (
            <ChoiceChip
              key={m}
              label={t(`discover.views.${m}`)}
              selected={mode === m}
              onPress={() => {
                setHints(null);
                setMode(m);
              }}
              locale={locale}
            />
          ))}
        </View>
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
    body = <EmptyDeck hints={hints} busy={applying} onHint={(h) => void applyHint(h)} />;
  else if (view === 'deck')
    body = (
      <SwipeDeck
        ref={deckRef}
        cards={deck.cards}
        busy={deck.busy}
        onSwipe={onSwipe}
        onOpen={open}
        onVerify={() => router.push('/profile/verify')}
      />
    );
  else body = null;

  return (
    <>
      {view === 'list' && !empty && deck.status === 'ready' ? (
        <FlatList
          style={styles.list}
          contentContainerStyle={styles.listContent}
          data={deck.cards}
          keyExtractor={(c) => `${c.person.id}|${c.listing?.id ?? ''}`}
          ListHeaderComponent={header}
          renderItem={({ item }) => (
            <DeckCardView
              card={item}
              compact
              onOpen={() => open(item)}
              onVerify={() => router.push('/profile/verify')}
            />
          )}
          onEndReachedThreshold={0.5}
          testID="discover-list"
        />
      ) : (
        <Screen
          footer={
            view === 'deck' && deck.status === 'ready' && deck.cards.length > 0 ? (
              <DeckButtons
                card={deck.cards[0]}
                disabled={deck.busy}
                onAnswer={(a) => deckRef.current?.answer(a)}
              />
            ) : undefined
          }
        >
          <Text style={textStyle('display', locale)} accessibilityRole="header">
            {t('tabs.discover')}
          </Text>
          {header}
          {body}
        </Screen>
      )}
      <MatchSheet
        card={matched?.card ?? null}
        answer={matched?.answer ?? null}
        onClose={() => setMatched(null)}
        onSayHi={() => {
          setMatched(null);
          // Chat arrives with M5; the match is on the Rishtas tab.
          router.push('/rishtas');
        }}
      />
      <LimitSheet
        open={limitOpen}
        limit={likeLimit}
        onClose={() => setLimitOpen(false)}
        onBiodata={() => {
          setLimitOpen(false);
          router.push('/profile/biodata');
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: { gap: theme.space['3'] },
  toggles: { flexDirection: 'row', gap: theme.space['2'], flexWrap: 'wrap' },
  centered: { gap: theme.space['3'] },
  list: { flex: 1, backgroundColor: theme.color.bg.app },
  listContent: {
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingTop: theme.space['4'],
    paddingBottom: theme.layout.dockReserve,
    gap: theme.space['4'],
  },
});
