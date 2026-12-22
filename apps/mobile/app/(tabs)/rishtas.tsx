import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { lastMessageTime, LIST_POLL_MS, previewOf, rishtaSections } from '@flatrimony/client';
import { formatDate, formatTime } from '@flatrimony/i18n';
import type { MatchSummary, Meetup } from '@flatrimony/shared';
import { fetchMatches, fetchUpcomingMeetups } from '../../src/chat/api';
import { fetchLikesCount } from '../../src/discover/api';
import { useMe } from '../../src/me';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { CalendarBlank, ChatsCircle, Heart, SealCheck, WarningCircle } from '../../src/ui/icons';
import { Notice } from '../../src/ui/Notice';

/**
 * Rishtas (T5.3; FR-CHAT-01; docs/06 §8.9): new Rishtas nobody has written in yet (avatars), then
 * chats, newest first, with the last message and unread count. Refreshed while in front and on
 * pull-down. How many people liked the member sits on top: Move Pass shows who (FR-PAY-01). Then
 * "Upcoming Pehli Mulaqat": every Rishta's meet-ups still ahead, soonest first; a tap opens the chat.
 */
export default function RishtasScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  /** People who liked the member and are not answered yet (Move Pass shows who, FR-PAY-01). */
  const [likes, setLikes] = useState<number | null>(null);
  /** Meet-ups still ahead across the member's Rishtas (docs/06 §8.9). */
  const [upcoming, setUpcoming] = useState<Meetup[]>([]);

  const load = useCallback(async () => {
    void fetchLikesCount().then(setLikes);
    void fetchUpcomingMeetups().then((r) => {
      if (r.ok) setUpcoming(r.data.data);
    });
    const res = await fetchMatches();
    if (res.ok) {
      setMatches(res.data.data);
      setError(false);
    } else setError(true);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => void load(), LIST_POLL_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  const open = (m: MatchSummary) =>
    router.push({ pathname: '/chat/[matchId]', params: { matchId: m.id } });
  const { fresh, chats } = rishtaSections(matches ?? []);
  // Only meet-ups of Rishtas in the list (a match closed meanwhile drops out with it).
  const byId = new Map((matches ?? []).map((m) => [m.id, m]));
  const meetups = upcoming.flatMap((mu) => {
    const m = byId.get(mu.matchId);
    return m ? [{ meetup: mu, match: m }] : [];
  });

  const header = (
    <View style={styles.header}>
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('tabs.rishtas')}
      </Text>
      {error ? <Notice tone="error" locale={locale} message={t('rishtas.loadError')} /> : null}
      {likes ? (
        <Pressable
          onPress={() =>
            router.push(me?.entitlements.movePass.active ? '/likes' : '/profile/move-pass')
          }
          style={styles.likes}
          accessibilityRole="button"
          testID="rishtas-likes"
        >
          <Heart size={22} color={theme.semantic.match.like} weight="fill" />
          <View style={{ flex: 1, gap: theme.space['1'] }}>
            <Text style={[textStyle('label', locale), styles.primary]}>
              {t('rishtas.likes.count', { count: likes })}
            </Text>
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {me?.entitlements.movePass.active
                ? t('rishtas.likes.see')
                : t('rishtas.likes.movePass')}
            </Text>
          </View>
        </Pressable>
      ) : null}
      {meetups.length ? (
        <View style={styles.section} testID="rishtas-upcoming">
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('rishtas.upcoming')}
          </Text>
          {meetups.map(({ meetup, match }) => {
            const when = t('meetup.when', {
              date: formatDate(meetup.startsAt, locale),
              time: formatTime(meetup.startsAt, locale),
            });
            const place = meetup.isFlatVisit ? t('meetup.theFlat') : meetup.placeName;
            const status = t(`meetup.status.${meetup.status}`);
            return (
              <Pressable
                key={meetup.id}
                onPress={() => open(match)}
                style={styles.row}
                accessibilityRole="button"
                accessibilityLabel={[
                  t('rishtas.upcomingWith', { name: match.other.displayName }),
                  when,
                  place,
                  status,
                ].join(', ')}
                testID={`rishtas-upcoming-${meetup.id}`}
              >
                <Avatar match={match} size={48} />
                <View style={styles.rowText}>
                  <View style={styles.rowTop}>
                    <Text
                      style={[textStyle('label', locale), styles.primary, styles.preview]}
                      numberOfLines={1}
                    >
                      {match.other.displayName}
                    </Text>
                    <View
                      style={[
                        styles.pill,
                        meetup.status === 'accepted' ? styles.pillOn : styles.pillProposed,
                      ]}
                    >
                      <Text style={[textStyle('caption', locale), styles.primary]}>{status}</Text>
                    </View>
                  </View>
                  <View style={styles.warning}>
                    <CalendarBlank size={16} color={theme.color.text.secondary} />
                    <Text
                      style={[textStyle('caption', locale), styles.secondary, styles.preview]}
                      numberOfLines={2}
                    >
                      {when} · {place}
                    </Text>
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {fresh.length ? (
        <View style={styles.section}>
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('rishtas.newRishtas')}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.fresh}
          >
            {fresh.map((m) => (
              <Pressable
                key={m.id}
                onPress={() => open(m)}
                style={styles.freshItem}
                accessibilityRole="button"
                accessibilityLabel={t('rishtas.sayHi', { name: m.other.displayName })}
                testID={`rishta-new-${m.other.id}`}
              >
                <Avatar match={m} size={64} />
                <Text style={[textStyle('label', locale), styles.primary]} numberOfLines={1}>
                  {m.other.displayName}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      {chats.length ? (
        <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
          {t('rishtas.chats')}
        </Text>
      ) : null}
    </View>
  );

  if (matches === null && !error)
    return (
      <SafeAreaView style={[styles.safe, styles.centered]}>
        <ActivityIndicator
          color={theme.color.brand.primary}
          accessibilityLabel={t('state.loading')}
        />
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <FlatList
        data={chats}
        keyExtractor={(m) => m.id}
        ListHeaderComponent={header}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load().finally(() => setRefreshing(false));
            }}
          />
        }
        renderItem={({ item }) => (
          <ChatRow match={item} me={me?.id ?? ''} onPress={() => open(item)} />
        )}
        ListEmptyComponent={
          fresh.length === 0 && matches ? (
            <View style={styles.empty} testID="rishtas-empty">
              <View style={styles.hero}>
                <ChatsCircle size={36} color={theme.color.brand.primary} weight="fill" />
              </View>
              <Text style={[textStyle('h2', locale), styles.primary, styles.center]}>
                {t('rishtas.emptyTitle')}
              </Text>
              <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
                {t('rishtas.emptyBody')}
              </Text>
            </View>
          ) : undefined
        }
        testID="rishtas-list"
      />
    </SafeAreaView>
  );
}

function ChatRow({ match, me, onPress }: { match: MatchSummary; me: string; onPress: () => void }) {
  const { t, locale } = useT();
  const preview = previewOf(match, me);
  const line =
    'text' in preview
      ? preview.mine
        ? t('rishtas.you', { text: preview.text })
        : preview.text
      : t(preview.key, preview.params);
  const unread = match.unreadCount > 0;
  return (
    <Pressable
      onPress={onPress}
      style={styles.row}
      accessibilityRole="button"
      accessibilityLabel={[
        t('rishtas.openChat', { name: match.other.displayName }),
        unread ? t('rishtas.unread', { count: match.unreadCount }) : null,
        // The row's label replaces its children for screen readers: say what they show.
        match.lastMessage?.warning ? t('rishtas.warning') : line,
      ]
        .filter(Boolean)
        .join(', ')}
      testID={`rishta-chat-${match.other.id}`}
    >
      <Avatar match={match} size={52} />
      <View style={styles.rowText}>
        <View style={styles.rowTop}>
          <View style={styles.nameRow}>
            <Text style={[textStyle('h3', locale), styles.primary]} numberOfLines={1}>
              {match.other.displayName}
            </Text>
            {match.other.verified ? (
              <SealCheck size={16} color={theme.semantic.status.verified.fg} weight="fill" />
            ) : null}
          </View>
          {match.lastMessageAt ? (
            <Text style={[textStyle('caption', locale), styles.muted]}>
              {lastMessageTime(match.lastMessageAt, locale)}
            </Text>
          ) : null}
        </View>
        <View style={styles.rowTop}>
          {match.lastMessage?.warning ? (
            <View style={styles.warning}>
              <WarningCircle size={14} color={theme.semantic.status.pending.fg} weight="fill" />
              <Text style={[textStyle('caption', locale), styles.warningText]}>
                {t('rishtas.warning')}
              </Text>
            </View>
          ) : (
            <Text
              style={[
                textStyle('body', locale),
                unread ? styles.primary : styles.muted,
                styles.preview,
              ]}
              numberOfLines={1}
            >
              {line}
            </Text>
          )}
          {unread ? (
            <View style={styles.badge} testID={`rishta-unread-${match.other.id}`}>
              <Text style={[textStyle('label', locale), styles.badgeText]}>
                {match.unreadCount}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function Avatar({ match, size }: { match: MatchSummary; size: number }) {
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size },
        match.other.verified && styles.avatarVerified,
      ]}
    >
      {match.other.photoUrl ? (
        <Image
          source={{ uri: match.other.photoUrl }}
          style={styles.avatarImage}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <Text style={[textStyle('h2', 'en'), styles.primary]}>
          {match.other.displayName.slice(0, 1)}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  likes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    minHeight: 64,
  },
  safe: { flex: 1, backgroundColor: theme.color.bg.app },
  centered: { alignItems: 'center', justifyContent: 'center' },
  list: {
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingTop: theme.space['4'],
    paddingBottom: theme.layout.dockReserve,
    gap: theme.space['2'],
  },
  header: { gap: theme.space['4'], marginBottom: theme.space['2'] },
  section: { gap: theme.space['2'] },
  fresh: { gap: theme.space['3'] },
  freshItem: { alignItems: 'center', gap: theme.space['1'], width: 72 },
  row: {
    flexDirection: 'row',
    gap: theme.space['3'],
    alignItems: 'center',
    padding: theme.space['3'],
    borderRadius: theme.radius.lg,
    backgroundColor: theme.color.bg.surface,
    minHeight: 72,
  },
  rowText: { flex: 1, gap: theme.space['1'] },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space['2'],
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'], flexShrink: 1 },
  preview: { flex: 1 },
  badge: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: theme.space['2'],
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: theme.semantic.action.primary.fg },
  warning: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'], flex: 1 },
  warningText: { color: theme.semantic.status.pending.fg },
  avatar: {
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarVerified: { borderWidth: 2, borderColor: theme.semantic.status.verified.fg },
  avatarImage: { width: '100%', height: '100%' },
  empty: { gap: theme.space['3'], paddingVertical: theme.space['8'], alignItems: 'center' },
  hero: {
    width: 80,
    height: 80,
    borderRadius: theme.radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.brand.primarySubtle,
  },
  center: { textAlign: 'center' },
  pill: {
    paddingHorizontal: theme.space['2'],
    paddingVertical: 2,
    borderRadius: theme.radius.full,
  },
  pillOn: { backgroundColor: theme.semantic.status.verified.bg },
  pillProposed: { backgroundColor: theme.semantic.status.pending.bg },
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  muted: { color: theme.color.text.secondary },
});
