import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { formatDate, formatINR } from '@flatrimony/i18n';
import type { SwipeTarget } from '@flatrimony/client';
import type { EmptyHint, SwipeResponse } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import { Clock, Heart, Sparkle, Star } from '../ui/icons';

/**
 * "It's a Rishta!" (FR-DISC-06; design "It's a Rishta"): who, the score and what they share. A
 * member who is not verified yet is asked to verify before saying hi (docs/06 §8.7).
 */
export function MatchSheet({
  card,
  answer,
  verified,
  onSayHi,
  onVerify,
  onClose,
}: {
  card: SwipeTarget | null;
  answer: SwipeResponse | null;
  verified: boolean;
  onSayHi: () => void;
  onVerify: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const open = !!card && !!answer?.match;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {card && answer?.match ? (
          <View style={styles.sheet} testID="match-sheet" accessibilityViewIsModal>
            <View style={styles.hero}>
              <Heart size={44} color={theme.semantic.match.like} weight="fill" />
            </View>
            <Text style={[textStyle('display', locale), styles.center]} accessibilityRole="header">
              {t('discover.match.title')}
            </Text>
            <Text style={[textStyle('bodyLg', locale), styles.muted, styles.center]}>
              {t('discover.match.body', { name: card.person.displayName })}
            </Text>
            {card.listing ? (
              <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
                {t('discover.match.room', { area: card.listing.area.name })}
              </Text>
            ) : null}
            <View style={styles.score}>
              <Text style={[textStyle('h3', locale), { color: theme.semantic.match.score.fg }]}>
                {t('discover.match.score', { score: answer.match.rishta.score })}
              </Text>
            </View>
            {answer.match.rishta.agreements.length ? (
              <View style={styles.chips}>
                {answer.match.rishta.agreements.map((a) => (
                  <View key={a.attribute} style={styles.chip}>
                    <Text style={[textStyle('caption', locale), styles.primary]}>{a.label}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            {verified ? (
              <PrimaryButton
                testID="match-say-hi"
                label={t('discover.match.sayHi', { name: card.person.displayName })}
                onPress={onSayHi}
                locale={locale}
              />
            ) : (
              <PrimaryButton
                testID="match-verify"
                label={t('discover.match.verifyToSayHi')}
                onPress={onVerify}
                locale={locale}
              />
            )}
            <SecondaryButton
              testID="match-keep-swiping"
              label={t('discover.match.keepSwiping')}
              onPress={onClose}
              locale={locale}
              trailingArrow={false}
            />
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

/** FR-DISC-08 (design "Like limit sheet"): today's likes are used; when they come back. */
export function LimitSheet({
  limit,
  open,
  onBiodata,
  onClose,
  onMovePass,
}: {
  limit: number;
  open: boolean;
  onBiodata: () => void;
  onClose: () => void;
  /** Move Pass lifts the daily limit (FR-PAY-01). */
  onMovePass?: () => void;
}) {
  const { t, locale } = useT();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {/* Tapping outside the sheet closes it; screen readers use "Come back tomorrow". */}
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no"
        />
        <View style={[styles.sheet, styles.bottom]} testID="limit-sheet" accessibilityViewIsModal>
          <Text style={[textStyle('h2', locale), styles.primary]} accessibilityRole="header">
            {t('discover.limit.title', { limit })}
          </Text>
          <View style={styles.row}>
            <Clock size={20} color={theme.color.text.secondary} />
            <Text style={[textStyle('body', locale), styles.muted]}>
              {t('discover.limit.body')}
            </Text>
          </View>
          <Text style={[textStyle('body', locale), styles.muted]}>
            {t('discover.limit.biodata')}
          </Text>
          <PrimaryButton
            label={t('discover.limit.completeBiodata')}
            onPress={onBiodata}
            locale={locale}
          />
          {onMovePass ? (
            <SecondaryButton
              testID="limit-move-pass"
              label={t('discover.limit.movePass')}
              onPress={onMovePass}
              locale={locale}
              trailingArrow={false}
            />
          ) : null}
          <SecondaryButton
            testID="limit-later"
            label={t('discover.limit.later')}
            onPress={onClose}
            locale={locale}
            trailingArrow={false}
          />
        </View>
      </View>
    </Modal>
  );
}

/** FR-DISC-11 (design "Empty deck"): why it is empty, and one-tap fixes with counted numbers. */
export function EmptyDeck({
  hints,
  busy,
  onHint,
}: {
  hints: EmptyHint[] | null;
  busy: boolean;
  onHint: (hint: EmptyHint) => void;
}) {
  const { t, locale } = useT();
  const label = (h: EmptyHint): string => {
    switch (h.code) {
      case 'widen_budget':
        return t('discover.empty.widenBudget', {
          amount: formatINR(h.toMaxInr, locale),
          count: h.estimatedMore,
        });
      case 'widen_move_in':
        return t('discover.empty.widenMoveIn', {
          date: formatDate(h.toDate, locale),
          count: h.estimatedMore,
        });
      case 'add_areas':
        return t('discover.empty.addAreas', { count: h.estimatedMore });
      case 'verify_identity':
        return t('discover.empty.verify');
      case 'complete_profile':
        return t('discover.empty.completeProfile');
      case 'check_back_later':
        return t('discover.empty.checkBack');
    }
  };
  const actionable = (hints ?? []).filter((h) => h.code !== 'check_back_later');
  return (
    <View style={styles.empty} testID="deck-empty">
      <View style={styles.hero}>
        <Sparkle size={36} color={theme.color.brand.primary} weight="fill" />
      </View>
      <Text
        style={[textStyle('h2', locale), styles.primary, styles.center]}
        accessibilityRole="header"
      >
        {t('discover.empty.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
        {t('discover.empty.body')}
      </Text>
      {actionable.map((h) => (
        <SecondaryButton
          key={h.code}
          testID={`hint-${h.code}`}
          label={label(h)}
          onPress={() => onHint(h)}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
        />
      ))}
      {hints && actionable.length === 0 ? (
        <Text style={[textStyle('caption', locale), styles.muted, styles.center]}>
          {t('discover.empty.checkBack')}
        </Text>
      ) : null}
    </View>
  );
}

/** Move Pass (FR-PAY-01): a super like with an optional short note (contact details are hidden). */
export function SuperLikeSheet({
  name,
  open,
  onSend,
  onClose,
}: {
  name: string;
  open: boolean;
  onSend: (note: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const [note, setNote] = useState('');
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no"
        />
        <View
          style={[styles.sheet, styles.bottom]}
          testID="super-like-sheet"
          accessibilityViewIsModal
        >
          <View style={styles.hero}>
            <Star size={36} color={theme.color.brand.primary} weight="fill" />
          </View>
          <Text
            style={[textStyle('h2', locale), styles.primary, styles.center]}
            accessibilityRole="header"
          >
            {t('discover.superLike.title', { name })}
          </Text>
          <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
            {t('discover.superLike.body', { name })}
          </Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={note}
            onChangeText={setNote}
            maxLength={140}
            placeholder={t('discover.superLike.placeholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('discover.superLike.placeholder')}
            testID="super-like-note"
          />
          <PrimaryButton
            testID="super-like-send"
            label={t('discover.superLike.send')}
            onPress={() => {
              onSend(note);
              setNote('');
            }}
            locale={locale}
            trailingArrow={false}
          />
          <SecondaryButton
            label={t('common.cancel')}
            onPress={onClose}
            locale={locale}
            trailingArrow={false}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(23,19,31,0.55)',
    justifyContent: 'center',
    padding: theme.space['4'],
  },
  sheet: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.xl,
    padding: theme.space['6'],
    gap: theme.space['3'],
  },
  bottom: { marginTop: 'auto' },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  hero: {
    alignSelf: 'center',
    width: 80,
    height: 80,
    borderRadius: theme.radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.brand.primarySubtle,
  },
  center: { textAlign: 'center' },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  score: {
    alignSelf: 'center',
    backgroundColor: theme.semantic.match.score.bg,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['4'],
    paddingVertical: theme.space['1'],
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space['2'],
    justifyContent: 'center',
  },
  chip: {
    borderWidth: 1,
    borderColor: theme.color.border.default,
    borderRadius: theme.radius.full,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['1'],
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  empty: { gap: theme.space['3'], paddingVertical: theme.space['6'] },
});
