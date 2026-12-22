import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardSpace } from '../../src/ui/KeyboardSpace';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  blockerNotice,
  MESSAGE_MAX_CHARS,
  type PendingMessage,
  type SendProblem,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DecisionState, Meetup, Message, SharingState } from '@flatrimony/shared';
import { activeMeetup, joinNames } from '@flatrimony/client';
import {
  cancelMeetup,
  checkInMeetup,
  fetchDecision,
  fetchMeetups,
  fetchSharing,
  proposeMeetup,
  respondMeetup,
  sendDecision,
  share,
  shareRoom,
} from '../../src/chat/api';
import { DecisionCard, MeetupCard, MeetupPlanner } from '../../src/chat/Meetups';
import { ChatActions, ReportSheet } from '../../src/moderation/ChatActions';
import { fetchContacts } from '../../src/safety/api';
import { useSafety } from '../../src/safety/SafetyProvider';
import { ShareBar } from '../../src/chat/ShareBar';
import { confirmAction } from '../../src/ui/confirm';
import { MessageBubble, PendingBubble } from '../../src/chat/MessageBubble';
import { useChat } from '../../src/chat/useChat';
import { useMe } from '../../src/me';
import { VideoTourBar } from '../../src/chat/VideoTour';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../src/ui/buttons';
import {
  CalendarBlank,
  House,
  ImageSquare,
  PaperPlaneRight,
  SealCheck,
  ShieldCheck,
} from '../../src/ui/icons';
import { pickChatPhoto } from '../../src/chat/pickPhoto';
import { Notice } from '../../src/ui/Notice';
import { useSecureScreen } from '../../src/ui/useSecureScreen';

type Row = { type: 'message'; message: Message } | { type: 'pending'; pending: PendingMessage };

/**
 * A chat (T5.3; FR-CHAT-01, 02, 05, 08; docs/06 §8.9): the header with the other member (verified
 * badge, match %, status), a first-time "chat, then meet in public" note, the messages newest at
 * the bottom with receipts and warnings, and the composer, or why the caller cannot write yet
 * (verify, waiting for the other member to verify, chat ended). Screenshots are off (Android).
 */
/** Icebreaker prompts (FR-CHAT-09), shown while the chat is empty. */
const ICEBREAKERS = [
  'chat.icebreakers.one',
  'chat.icebreakers.two',
  'chat.icebreakers.three',
  'chat.icebreakers.four',
  'chat.icebreakers.five',
] as const;

export default function ChatScreen() {
  const { t, locale } = useT();
  const [reported, setReported] = useState<string | null>(null);
  const { matchId } = useLocalSearchParams<{ matchId: string }>();
  const { me } = useMe();
  const myId = me?.id ?? '';
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const submitting = useRef(false);
  const secure = useSecureScreen();

  const handlers = useMemo(
    () => ({
      problem: (p: SendProblem) => {
        if (p.kind === 'verify') return router.push('/profile/verify');
        // A changed match (ended, the other member no longer verified) shows as the banner in
        // place of the composer once the match reloads; only "gone" needs words here.
        if (p.kind === 'reload' && p.message !== 'chat.errors.gone') return;
        setNotice(p.message);
      },
    }),
    [],
  );
  const chat = useChat(matchId, myId, locale, handlers);

  // What each member shared (FR-CHAT-03, FR-LST-06): loaded on open, and again whenever a share
  // note arrives in the chat (the other member shared) or the match changes.
  const [sharing, setSharing] = useState<SharingState | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);
  const shareNotes = chat.messages.filter((m) => m.kind === 'contact_share').length;
  // A later answer always wins: a fetch that started before a share never overwrites its result.
  const sharingSeq = useRef(0);
  useEffect(() => {
    const seq = ++sharingSeq.current;
    void fetchSharing(matchId).then((res) => {
      if (seq === sharingSeq.current && res.ok) setSharing(res.data);
    });
  }, [matchId, shareNotes, chat.match?.status, chat.match?.other.verified]);

  // Pehli Mulaqat (FR-MEET-01..03): the match's meet-ups and "Still interested?", loaded on open and
  // again whenever a meet-up or system note arrives or the match changes.
  const [meetups, setMeetups] = useState<Meetup[]>([]);
  const [decision, setDecision] = useState<DecisionState | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planProblem, setPlanProblem] = useState<MessageKey | null>(null);
  const [meetupBusy, setMeetupBusy] = useState(false);
  // A new planner each time it opens (no stale time or place from the last opening).
  const [planKey, setPlanKey] = useState(0);
  // "Suggest another time": the proposal to decline once the new plan is sent (not before).
  const [suggestFor, setSuggestFor] = useState<string | null>(null);
  const openPlanner = (declineFirst: string | null = null) => {
    setPlanProblem(null);
    setSuggestFor(declineFirst);
    setPlanKey((k) => k + 1);
    setPlanning(true);
  };
  /** Runs a meet-up action with the buttons held, never leaving them stuck if it throws. */
  const safety = useSafety();
  /**
   * "Share live location" on a meet-up (T5.6; FR-SAFE-02): needs a trusted contact (else the
   * contacts screen opens), asks first naming who gets the link, then starts sharing.
   */
  const shareLocation = async (meetupId: string) => {
    const contacts = await fetchContacts();
    if (!contacts.ok) return setNotice('safety.share.error');
    if (contacts.data.data.length === 0) return router.push('/profile/safety');
    const yes = await confirmAction({
      title: t('safety.share.confirmTitle'),
      message: t('safety.share.confirmBody', {
        names: joinNames(
          contacts.data.data.map((c) => c.name),
          locale,
        ),
      }),
      confirmLabel: t('safety.share.confirm'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    const r = await safety.start(meetupId);
    if (!r.ok) setNotice(r.problem);
  };

  const withBusy = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    setMeetupBusy(true);
    try {
      return await work();
    } catch {
      setNotice('chat.errors.generic');
      return undefined;
    } finally {
      setMeetupBusy(false);
    }
  };
  const meetupNotes = chat.messages.filter(
    (m) => m.kind === 'meetup' || m.kind === 'system',
  ).length;
  const meetupSeq = useRef(0);
  const loadMeetups = useCallback(async () => {
    const seq = ++meetupSeq.current;
    const [list, dec] = await Promise.all([fetchMeetups(matchId), fetchDecision(matchId)]);
    if (seq !== meetupSeq.current) return;
    if (list.ok) setMeetups(list.data.data);
    if (dec.ok) setDecision(dec.data);
  }, [matchId]);
  useEffect(() => {
    void loadMeetups();
  }, [loadMeetups, meetupNotes, chat.match?.status]);

  const afterMeetupChange = (res: { ok: boolean; problem?: MessageKey }) => {
    void loadMeetups();
    void chat.reload();
    if (!res.ok && res.problem) setNotice(res.problem);
  };

  const doShare = async (what: 'contact' | 'address' | 'request') => {
    const name = chat.match?.other.displayName ?? '';
    const words: Record<typeof what, readonly [MessageKey, MessageKey]> = {
      contact: ['chat.share.confirmNumberTitle', 'chat.share.confirmNumberBody'],
      address: ['chat.share.confirmAddressTitle', 'chat.share.confirmAddressBody'],
      request: sharing?.address.shared
        ? ['chat.share.confirmShowTitle', 'chat.share.confirmShowBody']
        : ['chat.share.confirmRequestTitle', 'chat.share.confirmRequestBody'],
    } as const;
    const ok = await confirmAction({
      title: t(words[what][0], { name }),
      message: t(words[what][1], { name }),
      confirmLabel: t('chat.share.confirm'),
      cancelLabel: t('chat.share.cancel'),
    });
    if (!ok) return;
    setSharingBusy(true);
    setNotice(null);
    const seq = ++sharingSeq.current;
    const res = await share(matchId, what);
    setSharingBusy(false);
    if (res.ok) {
      if (seq === sharingSeq.current) setSharing(res.state);
      return;
    }
    handlers.problem(res.problem);
    void chat.reload();
  };

  // T5.4 follow-up: an owner shows one of their live rooms in a person match.
  const doShowRoom = async (room: { listingId: string; title: string }) => {
    const name = chat.match?.other.displayName ?? '';
    const ok = await confirmAction({
      title: t('chat.share.room.confirmTitle', { title: room.title, name }),
      message: t('chat.share.room.confirmBody', { name }),
      confirmLabel: t('chat.share.room.confirm'),
      cancelLabel: t('chat.share.cancel'),
    });
    if (!ok) return;
    setSharingBusy(true);
    setNotice(null);
    const seq = ++sharingSeq.current;
    const res = await shareRoom(matchId, room.listingId);
    setSharingBusy(false);
    if (res.ok) {
      if (seq === sharingSeq.current) setSharing(res.state);
      return;
    }
    handlers.problem(res.problem);
    void chat.reload();
  };

  useFocusEffect(
    useCallback(() => {
      chat.setFocused(true);
      return () => chat.setFocused(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chat.setFocused]),
  );

  const close = () => (router.canGoBack() ? router.back() : router.replace('/rishtas'));
  const rows: Row[] = [
    ...chat.pending.map((p) => ({ type: 'pending' as const, pending: p })),
    ...chat.messages.map((m) => ({ type: 'message' as const, message: m })),
  ];

  if (chat.status === 'loading' && !chat.match)
    return (
      <SafeAreaView style={styles.safe}>
        <ActivityIndicator
          color={theme.color.brand.primary}
          accessibilityLabel={t('state.loading')}
        />
      </SafeAreaView>
    );
  if (chat.status === 'gone' || (chat.status === 'error' && !chat.match))
    return (
      <SafeAreaView style={[styles.safe, styles.padded]}>
        <BackButton label={t('chat.back')} onPress={close} />
        <Notice
          tone={chat.status === 'gone' ? 'info' : 'error'}
          locale={locale}
          message={t(chat.status === 'gone' ? 'chat.errors.gone' : 'chat.loadError')}
        />
        {chat.status === 'error' ? (
          <SecondaryButton
            label={t('chat.retry')}
            onPress={() => void chat.reload()}
            locale={locale}
            trailingArrow={false}
          />
        ) : null}
      </SafeAreaView>
    );

  const match = chat.match;
  const blocker = match ? blockerNotice(match.chatBlocker) : null;
  const send = () => {
    const body = draft.trim();
    // Two taps in the same instant read the same draft: send it once.
    if (!body || submitting.current) return;
    submitting.current = true;
    setTimeout(() => {
      submitting.current = false;
    }, 300);
    setNotice(null);
    setDraft('');
    chat.send(body);
  };
  /** FR-CHAT-02: pick a photo; it shows at once and sends in the background. */
  const sendPhoto = async () => {
    let uri: string | null;
    try {
      uri = await pickChatPhoto();
    } catch {
      return setNotice('chat.photo.errors.failed');
    }
    if (!uri) return;
    setNotice(null);
    chat.sendPhoto(uri);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardSpace>
        <View style={styles.header}>
          <BackButton label={t('chat.back')} onPress={close} />
          {match ? (
            <Pressable
              style={styles.who}
              // The name inside is the screen's heading; the row opens the profile.
              accessible={false}
              onPress={() =>
                router.push({
                  pathname: '/profiles/[id]',
                  params: { id: match.other.id, match: match.id },
                })
              }
              testID="chat-header"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('chat.viewProfile', { name: match.other.displayName })}
                onPress={() =>
                  router.push({
                    pathname: '/profiles/[id]',
                    params: { id: match.other.id, match: match.id },
                  })
                }
                hitSlop={4}
              >
                <Avatar
                  name={match.other.displayName}
                  url={match.other.photoUrl}
                  verified={match.other.verified}
                />
              </Pressable>
              <View style={styles.whoText}>
                <View style={styles.nameRow}>
                  <Text
                    style={[textStyle('h3', locale), styles.primary]}
                    numberOfLines={1}
                    accessibilityRole="header"
                  >
                    {match.other.displayName}
                  </Text>
                  {match.other.verified ? (
                    <View accessible accessibilityLabel={t('chat.verified')}>
                      <SealCheck
                        size={18}
                        color={theme.semantic.status.verified.fg}
                        weight="fill"
                      />
                    </View>
                  ) : null}
                </View>
                <Text style={[textStyle('caption', locale), styles.muted]}>
                  {t('chat.match', { score: match.rishta.score })} ·{' '}
                  {t(`chat.status.${match.status}`)}
                </Text>
              </View>
            </Pressable>
          ) : null}
          {match ? (
            // Report, block, unmatch (T5.8; FR-CHAT-06, 07): from the chat header.
            <ChatActions
              matchId={match.id}
              otherId={match.other.id}
              name={match.other.displayName}
              open={match.status !== 'closed'}
              onEnded={() => router.replace('/rishtas')}
            />
          ) : null}
        </View>
        {match ? (
          <ReportSheet
            open={reported !== null}
            name={match.other.displayName}
            matchId={match.id}
            otherId={match.other.id}
            target={{ type: 'message', id: reported ?? '' }}
            onClose={() => setReported(null)}
            onBlocked={() => router.replace('/rishtas')}
          />
        ) : null}

        {secure.firstTime ? (
          <Pressable
            onPress={secure.dismiss}
            style={styles.banner}
            accessibilityRole="button"
            accessibilityLabel={t('chat.secure')}
            testID="chat-secure-note"
          >
            <ShieldCheck size={18} color={theme.color.brand.primary} />
            <Text style={[textStyle('caption', locale), styles.primary, styles.flexShrink]}>
              {t('chat.secure')}
            </Text>
          </Pressable>
        ) : null}

        <FlatList
          style={styles.flex}
          contentContainerStyle={styles.list}
          inverted
          data={rows}
          keyExtractor={(r) => (r.type === 'message' ? r.message.id : r.pending.clientId)}
          renderItem={({ item }) =>
            item.type === 'message' &&
            item.message.kind === 'meetup' &&
            item.message.metadata.event === 'proposed' &&
            meetups.some((mu) => mu.id === item.message.metadata.meetupId) ? (
              <MeetupCard
                meetup={meetups.find((mu) => mu.id === item.message.metadata.meetupId)!}
                me={myId}
                name={match?.other.displayName ?? ''}
                busy={meetupBusy}
                onAnswer={(accept) =>
                  void withBusy(async () =>
                    afterMeetupChange(
                      await respondMeetup(String(item.message.metadata.meetupId), accept),
                    ),
                  )
                }
                onSuggest={() => openPlanner(String(item.message.metadata.meetupId))}
                sharing={!!safety.session}
                onShareLocation={() =>
                  void withBusy(() => shareLocation(String(item.message.metadata.meetupId)))
                }
                onCancel={() =>
                  void withBusy(async () =>
                    afterMeetupChange(await cancelMeetup(String(item.message.metadata.meetupId))),
                  )
                }
                onCheckIn={() =>
                  void withBusy(async () =>
                    afterMeetupChange(await checkInMeetup(String(item.message.metadata.meetupId))),
                  )
                }
              />
            ) : item.type === 'message' ? (
              <MessageBubble
                message={item.message}
                me={myId}
                otherName={match?.other.displayName ?? ''}
                onReport={setReported}
              />
            ) : (
              <PendingBubble
                pending={item.pending}
                onRetry={() => {
                  setNotice(null);
                  chat.retry(item.pending.clientId);
                }}
              />
            )
          }
          onEndReached={() => chat.hasOlder && void chat.loadOlder()}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            <View style={styles.timeline}>
              <ShieldCheck size={18} color={theme.semantic.status.verified.fg} />
              <Text style={[textStyle('caption', locale), styles.muted, styles.flexShrink]}>
                {t('chat.timeline')}
              </Text>
            </View>
          }
          ListEmptyComponent={
            match && !blocker ? (
              <View style={styles.empty}>
                <Text style={[textStyle('body', locale), styles.muted, styles.center]}>
                  {t('chat.empty', { name: match.other.displayName })}
                </Text>
                {/* Icebreakers (FR-CHAT-09; docs/06 §8.9): a tap writes one into the composer. */}
                <Text style={[textStyle('label', locale), styles.muted]}>
                  {t('chat.icebreakers.title')}
                </Text>
                <View style={styles.icebreakers} testID="chat-icebreakers">
                  {ICEBREAKERS.map((key) => (
                    <Pressable
                      key={key}
                      onPress={() => setDraft(t(key))}
                      accessibilityRole="button"
                      style={styles.icebreaker}
                    >
                      <Text style={[textStyle('body', locale), styles.primary]}>{t(key)}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : undefined
          }
          testID="chat-messages"
        />

        <View style={styles.footer}>
          {notice ? (
            <Notice
              tone="error"
              locale={locale}
              message={t(notice, { name: match?.other.displayName ?? '' })}
            />
          ) : null}
          {blocker && match ? (
            <View style={styles.blocker} testID="chat-blocker">
              <Text style={[textStyle('body', locale), styles.primary]}>
                {t(blocker, { name: match.other.displayName })}
              </Text>
              {match.chatBlocker === 'verification.required' ? (
                <PrimaryButton
                  label={t('chat.blocker.verifyButton')}
                  onPress={() => router.push('/profile/verify')}
                  locale={locale}
                />
              ) : null}
            </View>
          ) : (
            <>
              {match && decision && (decision.open || match.status === 'moving_in') ? (
                <DecisionCard
                  name={match.other.displayName}
                  mine={decision.mine}
                  pakka={match.status === 'moving_in'}
                  busy={meetupBusy}
                  onAnswer={(yes) =>
                    void withBusy(async () => afterMeetupChange(await sendDecision(matchId, yes)))
                  }
                  onStay={() =>
                    router.push({
                      pathname: '/profile/stay',
                      params: { matchId, name: match.other.displayName },
                    })
                  }
                />
              ) : null}
              {match && match.status !== 'closed' ? (
                <VideoTourBar matchId={matchId} meId={me?.id} name={match.other.displayName} />
              ) : null}
              <View style={styles.chipRow}>
                {match &&
                !activeMeetup(meetups, new Date()) &&
                match.status !== 'moving_in' &&
                // One question at a time: "Still interested?" first, then plan another if wanted.
                !(decision?.open && decision.mine === null) ? (
                  <Pressable
                    style={styles.planChip}
                    onPress={() => openPlanner()}
                    accessibilityRole="button"
                    testID="meetup-plan"
                  >
                    <CalendarBlank size={18} color={theme.color.brand.primary} />
                    <Text style={[textStyle('label', locale), styles.primary]}>
                      {t('meetup.plan')}
                    </Text>
                  </Pressable>
                ) : null}
                {match ? (
                  <Pressable
                    style={styles.planChip}
                    onPress={() =>
                      router.push({
                        pathname: '/chat/house-rules',
                        params: { matchId, name: match.other.displayName },
                      })
                    }
                    accessibilityRole="button"
                    testID="house-rules-open"
                  >
                    <House size={18} color={theme.color.brand.primary} />
                    <Text style={[textStyle('label', locale), styles.primary]}>
                      {t('houseRules.chip')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {sharing && match ? (
                <ShareBar
                  state={sharing}
                  name={match.other.displayName}
                  busy={sharingBusy}
                  onShareNumber={() => void doShare('contact')}
                  onShareAddress={() => void doShare('address')}
                  onRequestAddress={() => void doShare('request')}
                  onShowRoom={(room) => void doShowRoom(room)}
                />
              ) : null}
              <View style={styles.composer}>
                <Pressable
                  onPress={() => void sendPhoto()}
                  disabled={!match}
                  accessibilityRole="button"
                  accessibilityLabel={t('chat.photo.send')}
                  style={[styles.photoButton, !match && styles.sendOff]}
                  testID="chat-photo"
                >
                  <ImageSquare size={24} color={theme.color.brand.primary} />
                </Pressable>
                <TextInput
                  style={[textStyle('bodyLg', locale), styles.input]}
                  value={draft}
                  onChangeText={setDraft}
                  placeholder={t('chat.placeholder')}
                  placeholderTextColor={theme.color.text.secondary}
                  maxLength={MESSAGE_MAX_CHARS}
                  multiline
                  accessibilityLabel={t('chat.placeholder')}
                  testID="chat-input"
                />
                <Pressable
                  onPress={send}
                  disabled={!draft.trim() || !match}
                  accessibilityRole="button"
                  accessibilityLabel={t('chat.sendLabel')}
                  style={[styles.send, (!draft.trim() || !match) && styles.sendOff]}
                  testID="chat-send"
                >
                  <PaperPlaneRight
                    size={22}
                    color={theme.semantic.action.primary.fg}
                    weight="fill"
                  />
                </Pressable>
              </View>
            </>
          )}
        </View>
      </KeyboardSpace>
      <MeetupPlanner
        key={planKey}
        open={planning}
        roomMatch={match?.kind === 'room'}
        busy={meetupBusy}
        problem={planProblem}
        onClose={() => setPlanning(false)}
        onPropose={(plan) =>
          void withBusy(async () => {
            // "Suggest another time": decline the old proposal only now, with the new plan ready.
            if (suggestFor) {
              const declined = await respondMeetup(suggestFor, false);
              if (!declined.ok) return setPlanProblem(declined.problem);
              setSuggestFor(null);
            }
            const res = await proposeMeetup(matchId, plan);
            if (!res.ok) return setPlanProblem(res.problem);
            setPlanning(false);
            void loadMeetups();
            void chat.reload();
          })
        }
      />
    </SafeAreaView>
  );
}

function Avatar({ name, url, verified }: { name: string; url: string | null; verified: boolean }) {
  return (
    <View style={[styles.avatar, verified && styles.avatarVerified]}>
      {url ? (
        <Image source={{ uri: url }} style={styles.avatarImage} accessibilityIgnoresInvertColors />
      ) : (
        <Text style={[textStyle('h3', 'en'), styles.primary]}>{name.slice(0, 1)}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { gap: theme.space['3'] },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  icebreakers: { gap: theme.space['2'] },
  icebreaker: {
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    backgroundColor: theme.color.bg.surface,
    paddingHorizontal: theme.space['4'],
    paddingVertical: theme.space['3'],
  },
  safe: { flex: 1, backgroundColor: theme.color.bg.app },
  padded: { padding: theme.layout.screenPaddingMobile, gap: theme.space['4'] },
  flex: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingVertical: theme.space['2'],
    borderBottomWidth: 1,
    borderBottomColor: theme.color.border.default,
    backgroundColor: theme.color.bg.surface,
  },
  who: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'], flex: 1 },
  whoText: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'] },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarVerified: { borderWidth: 2, borderColor: theme.semantic.status.verified.fg },
  avatarImage: { width: '100%', height: '100%' },
  banner: {
    flexDirection: 'row',
    gap: theme.space['2'],
    alignItems: 'center',
    margin: theme.space['3'],
    padding: theme.space['3'],
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.brand.primarySubtle,
  },
  list: { paddingHorizontal: theme.layout.screenPaddingMobile, paddingVertical: theme.space['3'] },
  timeline: {
    flexDirection: 'row',
    gap: theme.space['2'],
    alignItems: 'center',
    alignSelf: 'center',
    padding: theme.space['3'],
    marginBottom: theme.space['3'],
    borderRadius: theme.radius.md,
    backgroundColor: theme.semantic.status.verified.bg,
  },
  footer: {
    paddingHorizontal: theme.layout.screenPaddingMobile,
    paddingVertical: theme.space['2'],
    gap: theme.space['2'],
    borderTopWidth: 1,
    borderTopColor: theme.color.border.default,
    backgroundColor: theme.color.bg.surface,
  },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space['2'] },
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
    backgroundColor: theme.color.bg.app,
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
  photoButton: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.brand.primarySubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blocker: { gap: theme.space['2'], paddingVertical: theme.space['2'] },
  planChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: theme.space['2'],
    minHeight: 48,
    paddingHorizontal: theme.space['3'],
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.brand.primary,
    backgroundColor: theme.color.bg.surface,
  },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  center: { textAlign: 'center', marginTop: theme.space['6'] },
});
