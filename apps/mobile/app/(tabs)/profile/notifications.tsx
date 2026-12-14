import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { routeFor } from '@flatrimony/client';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import type { Notification } from '@flatrimony/shared';
import { fetchNotifications, markRead } from '../../../src/notifications/api';
import { useNotifications } from '../../../src/notifications/NotificationsProvider';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * The notification centre (T5.7; FR-NOTIF-02; docs/06 §8.13): newest first, unread marked with a
 * dot and a label, tap to open (and mark read), "Mark all as read", older ones on request; it
 * reloads whenever it comes back into view. Wording comes from each notification's key: never message content (FR-NOTIF-04).
 */
/** The moderation action an account notice is about, when the member can appeal it. */
function appealableAction(n: Notification): string | null {
  if (!n.type.startsWith('account.') || n.type === 'account.export_ready') return null;
  const id = n.params.actionId;
  return typeof id === 'string' ? id : null;
}

export default function NotificationsScreen() {
  const { t, locale } = useT();
  const { setUnread, unread } = useNotifications();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetchNotifications();
    setLoading(false);
    if (!r.ok) return setError(true);
    setError(false);
    setItems(r.data.data);
    setCursor(r.data.nextCursor);
    setUnread(r.data.unreadCount);
  }, [setUnread]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const more = async () => {
    if (!cursor || loading) return;
    setLoading(true);
    const r = await fetchNotifications(cursor);
    setLoading(false);
    if (!r.ok) return setError(true);
    setItems((list) => [...(list ?? []), ...r.data.data]);
    setCursor(r.data.nextCursor);
  };

  const open = async (n: Notification) => {
    if (!n.readAt) {
      setItems((list) =>
        (list ?? []).map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)),
      );
      const r = await markRead({ ids: [n.id] });
      if (r.ok) setUnread(r.data.count);
      // Not saved: show it unread again.
      else
        setItems((list) => (list ?? []).map((x) => (x.id === n.id ? { ...x, readAt: null } : x)));
    }
    // A decision on the member's account can be appealed once (PRD §9.4).
    const actionId = appealableAction(n);
    if (actionId) return router.push({ pathname: '/profile/appeal', params: { actionId } });
    const to = routeFor(n.deepLink);
    if (to !== '/profile/notifications') router.push(to);
  };

  const markAll = async () => {
    const r = await markRead({ all: true });
    if (!r.ok) return setError(true);
    setUnread(r.data.count);
    const now = new Date().toISOString();
    setItems((list) => (list ?? []).map((x) => ({ ...x, readAt: x.readAt ?? now })));
  };

  const title = (n: Notification) => {
    try {
      return t(n.titleKey as MessageKey, n.params as Record<string, string | number>);
    } catch {
      return t('inbox.title');
    }
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('inbox.title')}
      </Text>
      <View style={styles.actions}>
        {unread > 0 && (
          <Pressable
            testID="inbox-mark-all"
            accessibilityRole="button"
            onPress={() => void markAll()}
            style={styles.link}
          >
            <Text style={[textStyle('label', locale), styles.linkText]}>{t('inbox.markAll')}</Text>
          </Pressable>
        )}
        <Pressable
          testID="inbox-settings"
          accessibilityRole="button"
          onPress={() => router.push('/profile/notification-settings')}
          style={styles.link}
        >
          <Text style={[textStyle('label', locale), styles.linkText]}>{t('inbox.settings')}</Text>
        </Pressable>
      </View>

      {error && (
        <>
          <Notice tone="error" message={t('inbox.error')} locale={locale} />
          <SecondaryButton
            label={t('state.retry')}
            onPress={() => void load()}
            locale={locale}
            trailingArrow={false}
            testID="inbox-retry"
          />
        </>
      )}
      {items === null && !error && <ActivityIndicator color={theme.color.brand.primary} />}
      {items?.length === 0 && (
        <Text style={[textStyle('body', locale), styles.secondary]}>{t('inbox.empty')}</Text>
      )}

      <View style={styles.list} testID="inbox-list">
        {items?.map((n) => (
          <Pressable
            key={n.id}
            testID={`inbox-${n.id}`}
            accessibilityRole="button"
            accessibilityLabel={[
              title(n).replace(/[.।]\s*$/, ''),
              n.readAt ? null : t('inbox.unreadDot'),
              appealableAction(n) ? t('appeal.action') : null,
            ]
              .filter(Boolean)
              .join('. ')}
            onPress={() => void open(n)}
            style={({ pressed }) => [
              styles.row,
              !n.readAt && styles.rowUnread,
              pressed && styles.rowPressed,
            ]}
          >
            <View style={[styles.dot, !n.readAt && styles.dotOn]} />
            <View style={{ flex: 1, gap: theme.space['1'] }}>
              <Text style={[textStyle(n.readAt ? 'body' : 'label', locale), styles.primary]}>
                {title(n)}
              </Text>
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {`${formatDate(n.createdAt, locale)}, ${formatTime(n.createdAt, locale)}`}
              </Text>
              {appealableAction(n) && (
                <Text style={[textStyle('label', locale), styles.linkText]}>
                  {t('appeal.action')}
                </Text>
              )}
            </View>
          </Pressable>
        ))}
      </View>

      {cursor && (
        <SecondaryButton
          label={t('inbox.loadMore')}
          onPress={() => void more()}
          locale={locale}
          trailingArrow={false}
          testID="inbox-more"
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['3'] },
  link: { minHeight: 44, justifyContent: 'center' },
  linkText: { color: theme.color.brand.primary },
  list: { gap: theme.space['2'] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    minHeight: 64,
  },
  rowUnread: { backgroundColor: theme.color.brand.primarySubtle },
  rowPressed: { opacity: 0.8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  dotOn: { backgroundColor: theme.color.brand.primary },
});
