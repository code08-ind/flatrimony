import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardSpace } from '../../../src/ui/KeyboardSpace';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { type MessageKey } from '@flatrimony/i18n';
import { messageTime, CHAT_POLL_MS, MESSAGE_MAX_CHARS } from '@flatrimony/client';
import type { HomeMessage, Stay } from '@flatrimony/shared';
import { ReportSheet } from '../../../src/moderation/ChatActions';
import { useMe } from '../../../src/me';
import { fetchHomeChat, sendHomeMessage } from '../../../src/stay/api';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton } from '../../../src/ui/buttons';
import { Flag, PaperPlaneRight } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';

/** Newest first, one per id; incoming copies replace older ones. */
const merge = (current: HomeMessage[], incoming: HomeMessage[]) => {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
};

/**
 * The home chat (FR-CHAT-10; docs/06 §8.14): one conversation for everyone living in the stay.
 * Each member sees it from the day they joined; leaving ends it for them. It stays fresh by
 * checking every few seconds while open, like the 1:1 chat without Realtime.
 */
export default function HomeChatScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null | undefined>(undefined);
  const [messages, setMessages] = useState<HomeMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState<{ clientId: string; key: string; body: string } | null>(
    null,
  );
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [reporting, setReporting] = useState<HomeMessage | null>(null);
  const focused = useRef(false);
  const paged = useRef(false);

  const refresh = useCallback(async (stayId: string) => {
    const res = await fetchHomeChat(stayId);
    if (!res.ok) return setProblem('homeChat.loadError');
    setProblem((p) => (p === 'homeChat.loadError' ? null : p));
    setMessages((m) => merge(m, res.data.data));
    // The cursor to earlier messages comes from the first page only: later polls never bring the
    // "earlier messages" button back once it reached the start.
    if (!paged.current) {
      paged.current = true;
      setOlder(res.data.page.nextCursor);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void refreshStay().then((s) => {
        setStay(s);
        if (s) void refresh(s.id);
      });
      return () => {
        focused.current = false;
      };
    }, [refresh]),
  );

  useEffect(() => {
    if (!stay) return;
    const timer = setInterval(() => {
      if (focused.current) void refresh(stay.id);
    }, CHAT_POLL_MS);
    return () => clearInterval(timer);
  }, [stay, refresh]);

  const loadOlder = async () => {
    if (!stay || !older) return;
    const res = await fetchHomeChat(stay.id, older);
    if (!res.ok) return setProblem('homeChat.loadError');
    setMessages((m) => merge(m, res.data.data));
    setOlder(res.data.page.nextCursor);
  };

  const deliver = async (m: { clientId: string; key: string; body: string }) => {
    if (!stay) return;
    setSending(m);
    setProblem(null);
    const res = await sendHomeMessage(stay.id, m);
    if (res.ok) {
      setMessages((list) => merge(list, [res.data]));
      setSending(null);
      return;
    }
    setProblem(res.code === 'move_in.not_active' ? 'homeChat.ended' : 'homeChat.error');
    // Kept, so a tap on Send tries it again with the same ids.
    setSending({ ...m });
    setDraft(m.body);
  };

  const send = () => {
    const body = draft.trim();
    if (!body || !stay) return;
    // A retry of the failed message keeps its ids (the API answers a repeat once).
    const m =
      sending && sending.body === body
        ? sending
        : { clientId: randomUUID(), key: randomUUID(), body };
    setDraft('');
    void deliver(m);
  };

  const active = stay?.status === 'active';

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardSpace>
        <View style={styles.header}>
          <BackButton
            label={t('common.back')}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
          />
          <View style={styles.flex}>
            <Text style={textStyle('h2', locale)} accessibilityRole="header">
              {t('homeChat.title')}
            </Text>
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {t('homeChat.only')}
            </Text>
          </View>
        </View>
        {stay === undefined ? (
          <ActivityIndicator color={theme.color.brand.primary} style={styles.flex} />
        ) : (
          <FlatList
            style={styles.flex}
            contentContainerStyle={styles.list}
            inverted
            data={messages}
            keyExtractor={(m) => m.id}
            testID="home-chat-list"
            ListEmptyComponent={
              <Text style={[textStyle('body', locale), styles.empty]}>{t('homeChat.empty')}</Text>
            }
            ListFooterComponent={
              older ? (
                <Pressable onPress={() => void loadOlder()} style={styles.older}>
                  <Text style={[textStyle('label', locale), styles.link]}>
                    {t('homeChat.older')}
                  </Text>
                </Pressable>
              ) : undefined
            }
            renderItem={({ item }) => {
              const mine = item.senderId !== null && item.senderId === me?.id;
              return (
                <View
                  style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}
                  testID={`home-message-${item.id}`}
                >
                  {!mine ? (
                    <Text style={[textStyle('caption', locale), styles.name]}>
                      {item.senderName ?? t('homeChat.someone')}
                    </Text>
                  ) : null}
                  <View style={styles.line}>
                    <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
                      <Text style={[textStyle('bodyLg', locale), styles.text]} selectable>
                        {item.body}
                      </Text>
                      <Text style={[textStyle('caption', locale), styles.secondary, styles.time]}>
                        {messageTime(item.createdAt, locale)}
                      </Text>
                    </View>
                    {!mine && item.senderId ? (
                      <Pressable
                        onPress={() => setReporting(item)}
                        accessibilityRole="button"
                        accessibilityLabel={t('homeChat.report', {
                          name: item.senderName ?? t('homeChat.someone'),
                        })}
                        style={styles.report}
                        testID={`home-report-${item.id}`}
                      >
                        <Flag size={18} color={theme.color.text.secondary} />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            }}
          />
        )}
        {reporting?.senderId ? (
          <ReportSheet
            open
            name={reporting.senderName ?? t('homeChat.someone')}
            otherId={reporting.senderId}
            target={{ type: 'message', id: reporting.id }}
            blockByDefault={false}
            onClose={() => setReporting(null)}
            onBlocked={() => setReporting(null)}
          />
        ) : null}
        {problem ? <Notice tone="error" locale={locale} message={t(problem)} /> : null}
        {stay && !active ? (
          <Text style={[textStyle('caption', locale), styles.ended]}>{t('homeChat.ended')}</Text>
        ) : stay ? (
          <View style={styles.composer}>
            <TextInput
              style={[textStyle('bodyLg', locale), styles.input]}
              value={draft}
              onChangeText={setDraft}
              placeholder={t('homeChat.placeholder')}
              placeholderTextColor={theme.color.text.secondary}
              maxLength={MESSAGE_MAX_CHARS}
              multiline
              accessibilityLabel={t('homeChat.placeholder')}
              testID="home-chat-input"
            />
            <Pressable
              onPress={send}
              disabled={!draft.trim()}
              accessibilityRole="button"
              accessibilityLabel={t('homeChat.send')}
              style={[styles.send, !draft.trim() && styles.sendOff]}
              testID="home-chat-send"
            >
              <PaperPlaneRight size={22} color={theme.semantic.action.primary.fg} weight="fill" />
            </Pressable>
          </View>
        ) : null}
      </KeyboardSpace>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.color.bg.app },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingVertical: theme.space['2'],
  },
  list: { paddingHorizontal: theme.layout.screenPaddingMobile, paddingVertical: theme.space['3'] },
  empty: { color: theme.color.text.secondary, textAlign: 'center', marginTop: theme.space['6'] },
  older: { alignSelf: 'center', minHeight: 48, justifyContent: 'center' },
  link: { color: theme.color.brand.primary },
  row: { maxWidth: '82%', gap: theme.space['1'], marginVertical: theme.space['1'] },
  rowMine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  rowTheirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  name: { color: theme.color.text.secondary, marginLeft: theme.space['2'] },
  line: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%' },
  report: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  bubble: {
    flexShrink: 1,
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    gap: theme.space['1'],
  },
  mine: { backgroundColor: theme.color.brand.primarySubtle },
  theirs: { backgroundColor: theme.color.bg.surface, ...theme.elevation['1'] },
  text: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  time: { alignSelf: 'flex-end' },
  ended: {
    color: theme.color.text.secondary,
    textAlign: 'center',
    padding: theme.space['4'],
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: theme.space['2'],
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingVertical: theme.space['2'],
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 140,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.surface,
  },
  send: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendOff: { opacity: 0.4 },
});
