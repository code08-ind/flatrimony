import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { dragDecision } from '@flatrimony/client';
import type { DeckCard } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { ArrowCounterClockwise, Heart, Star, X } from '../ui/icons';
import { DeckCardView } from './DeckCardView';
import { RoundButton } from './RoundButton';

/**
 * The swipe deck (FR-DISC-01, 06; docs/06 §8.4): the top card follows a horizontal drag, shows a
 * LIKE or PASS stamp, and is liked or passed when let go past 35% of the width or flung (else it
 * springs back). DeckButtons do the same for everyone who cannot or would rather not drag (screen readers,
 * switch access). A locked card (FR-DISC-12) can only be passed.
 */
export interface SwipeDeckHandle {
  /** What the like and pass buttons do (the same as a drag past the threshold). */
  answer: (action: 'like' | 'pass') => void;
}

export const SwipeDeck = forwardRef<
  SwipeDeckHandle,
  {
    cards: readonly DeckCard[];
    onSwipe: (card: DeckCard, action: 'like' | 'pass') => void;
    onOpen: (card: DeckCard) => void;
    onVerify: () => void;
  }
>(function SwipeDeck({ cards, onSwipe, onOpen, onVerify }, ref) {
  const { t, locale } = useT();
  const { width } = useWindowDimensions();
  const position = useRef(new Animated.ValueXY()).current;
  const [leaving, setLeaving] = useState(false);
  /** A drag is under way or just ended: the release is not a tap on the card (web). */
  const dragged = useRef(false);
  const top = cards[0];
  const next = cards[1];

  const springBack = () =>
    Animated.spring(position, { toValue: { x: 0, y: 0 }, useNativeDriver: false }).start();

  // A new top card starts in the middle (reset here, not before the old card leaves, so the
  // answered card never flashes back for a frame).
  const topKey = top ? `${top.person.id}|${top.listing?.id ?? ''}` : '';
  useEffect(() => {
    position.setValue({ x: 0, y: 0 });
    setLeaving(false);
  }, [topKey, position]);

  const finish = (action: 'like' | 'pass') => {
    if (!top || leaving) return springBack();
    if (action === 'like' && top.locked) {
      springBack();
      return onVerify();
    }
    setLeaving(true);
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      const done = () => onSwipe(top, action);
      if (reduce) return done();
      Animated.timing(position, {
        toValue: { x: (action === 'like' ? 1.5 : -1.5) * width, y: 0 },
        duration: 220,
        useNativeDriver: false,
      }).start(done);
    });
  };

  useImperativeHandle(ref, () => ({ answer: finish }));

  const responder = useMemo(
    () =>
      PanResponder.create({
        // Horizontal drags only: vertical ones scroll the card's details.
        onMoveShouldSetPanResponder: (_e, g) =>
          Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
        onPanResponderGrant: () => {
          dragged.current = true;
        },
        onPanResponderMove: Animated.event([null, { dx: position.x, dy: position.y }], {
          useNativeDriver: false,
        }),
        onPanResponderRelease: (_e, g) => {
          // The click that follows the release on web lands after this; clear the flag after it.
          setTimeout(() => {
            dragged.current = false;
          }, 0);
          const decision = dragDecision(g.dx, width, g.vx);
          if (decision) finish(decision);
          else springBack();
        },
        onPanResponderTerminate: () => {
          dragged.current = false;
          springBack();
        },
      }),
    // finish reads the current card through closure; rebuild when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [top, width, leaving],
  );

  if (!top) return null;
  const rotate = position.x.interpolate({
    inputRange: [-width, 0, width],
    outputRange: ['-10deg', '0deg', '10deg'],
  });
  const likeOpacity = position.x.interpolate({
    inputRange: [0, width * 0.3],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const passOpacity = position.x.interpolate({
    inputRange: [-width * 0.3, 0],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.wrap}>
      <View style={styles.stack}>
        {next ? (
          <View
            style={[styles.layer, styles.under]}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            aria-hidden
          >
            <DeckCardView card={next} />
          </View>
        ) : null}
        <Animated.View
          {...responder.panHandlers}
          style={[
            styles.layer,
            { transform: [{ translateX: position.x }, { translateY: position.y }, { rotate }] },
          ]}
        >
          <DeckCardView
            card={top}
            onOpen={() => !dragged.current && onOpen(top)}
            onVerify={onVerify}
          />
          <Animated.View
            style={[styles.stamp, styles.stampLike, { opacity: likeOpacity }]}
            pointerEvents="none"
          >
            <Text style={[textStyle('h2', locale), { color: theme.semantic.match.like }]}>
              {t('discover.stamps.like')}
            </Text>
          </Animated.View>
          <Animated.View
            style={[styles.stamp, styles.stampPass, { opacity: passOpacity }]}
            pointerEvents="none"
          >
            <Text style={[textStyle('h2', locale), { color: theme.semantic.match.pass }]}>
              {t('discover.stamps.pass')}
            </Text>
          </Animated.View>
        </Animated.View>
      </View>
    </View>
  );
});

/**
 * The like and pass buttons, pinned under the deck (Screen's footer) so they stay in reach whatever
 * the card's height.
 */
export function DeckButtons({
  card,
  onAnswer,
  movePass = false,
  onSuperLike,
  onRewind,
}: {
  card: DeckCard | undefined;
  onAnswer: (action: 'like' | 'pass') => void;
  /** Move Pass (FR-PAY-01): undo the last swipe and super like with a note. */
  movePass?: boolean;
  onSuperLike?: () => void;
  onRewind?: () => void;
}) {
  const { t } = useT();
  if (!card) return null;
  return (
    <View style={styles.buttons}>
      {movePass && onRewind ? (
        <RoundButton
          testID="deck-rewind"
          label={t('discover.actions.rewindLabel')}
          onPress={onRewind}
          icon={
            <ArrowCounterClockwise size={26} color={theme.color.text.secondary} weight="bold" />
          }
        />
      ) : null}
      <RoundButton
        testID="deck-pass"
        label={t('discover.actions.passLabel', { name: card.person.displayName })}
        onPress={() => onAnswer('pass')}
        icon={<X size={30} color={theme.semantic.match.pass} weight="bold" />}
      />
      {movePass && onSuperLike ? (
        <RoundButton
          testID="deck-super-like"
          label={t('discover.actions.superLikeLabel', { name: card.person.displayName })}
          onPress={onSuperLike}
          icon={<Star size={28} color={theme.color.brand.primary} weight="fill" />}
        />
      ) : null}
      <RoundButton
        testID="deck-like"
        label={t('discover.actions.likeLabel', { name: card.person.displayName })}
        onPress={() => onAnswer('like')}
        large
        icon={<Heart size={36} color={theme.semantic.match.like} weight="fill" />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {},
  stack: { position: 'relative' },
  layer: { width: '100%' },
  under: {
    position: 'absolute',
    top: 8,
    left: 0,
    right: 0,
    transform: [{ scale: 0.97 }],
    opacity: 0.7,
  },
  stamp: {
    position: 'absolute',
    top: theme.space['8'],
    borderWidth: 3,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
    backgroundColor: theme.color.bg.surface,
  },
  stampLike: {
    left: theme.space['4'],
    borderColor: theme.semantic.match.like,
    transform: [{ rotate: '-12deg' }],
  },
  stampPass: {
    right: theme.space['4'],
    borderColor: theme.semantic.match.pass,
    transform: [{ rotate: '12deg' }],
  },
  buttons: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.space['6'],
  },
});
