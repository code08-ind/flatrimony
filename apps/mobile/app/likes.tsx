import { useCallback, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate } from '@flatrimony/i18n';
import type { LikeReceived } from '@flatrimony/shared';
import { fetchLikesReceived } from '../src/discover/api';
import { textStyle, theme } from '../src/theme';
import { useT } from '../src/useT';
import { BackButton } from '../src/ui/buttons';
import { Star } from '../src/ui/icons';
import { Notice } from '../src/ui/Notice';
import { Screen } from '../src/ui/Screen';

/**
 * Likes received (Move Pass; FR-PAY-01; docs/06 §5.1 Rishtas): who liked the member and is not
 * answered yet, newest first, super likes with their note. Opening one shows their profile, where
 * the member likes back (a Rishta) or passes.
 */
export default function LikesScreen() {
  const { t, locale } = useT();
  const [likes, setLikes] = useState<LikeReceived[] | null | undefined>(undefined);

  useFocusEffect(
    useCallback(() => {
      void fetchLikesReceived(locale).then(setLikes);
    }, [locale]),
  );

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/rishtas'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('rishtas.likes.title')}
      </Text>
      {likes === undefined ? <ActivityIndicator color={theme.color.brand.primary} /> : null}
      {likes === null ? (
        <Notice tone="error" locale={locale} message={t('rishtas.likes.error')} />
      ) : null}
      {likes?.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>{t('rishtas.likes.none')}</Text>
      ) : null}
      {likes?.map((l) => (
        <Pressable
          key={l.person.id}
          style={styles.row}
          accessibilityRole="button"
          testID={`like-${l.person.id}`}
          onPress={() =>
            router.push({
              pathname: '/profiles/[id]',
              params: { id: l.person.id },
            })
          }
        >
          {l.person.photos[0] ? (
            <Image source={{ uri: l.person.photos[0].url }} style={styles.avatar} />
          ) : (
            <View style={[styles.avatar, styles.initial]}>
              <Text style={[textStyle('h3', locale), styles.brand]}>
                {l.person.displayName.slice(0, 1)}
              </Text>
            </View>
          )}
          <View style={styles.flex}>
            <View style={styles.line}>
              <Text style={[textStyle('label', locale), styles.primary]}>
                {l.person.age ? `${l.person.displayName}, ${l.person.age}` : l.person.displayName}
              </Text>
              {l.superLike ? (
                <Star size={16} color={theme.color.brand.primary} weight="fill" />
              ) : null}
            </View>
            {l.note ? (
              <Text style={[textStyle('body', locale), styles.primary]} numberOfLines={2}>
                “{l.note}”
              </Text>
            ) : null}
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {t('rishtas.likes.when', { date: formatDate(l.likedAt, locale) })}
            </Text>
          </View>
        </Pressable>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  flex: { flex: 1, gap: theme.space['1'] },
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['3'],
    minHeight: 72,
  },
  avatar: { width: 56, height: 56, borderRadius: theme.radius.full },
  initial: {
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
