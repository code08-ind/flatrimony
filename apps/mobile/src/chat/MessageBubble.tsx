import { useState } from 'react';
import { Image, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { type MessageKey } from '@flatrimony/i18n';
import { messageTime, receiptOf, type PendingMessage, type Receipt } from '@flatrimony/client';
import type { Message } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Check, Checks, Clock, ImageSquare, LockSimple, WarningCircle, X } from '../ui/icons';

/**
 * One message (docs/06 §8.9; FR-CHAT-02, 05): the caller's on the right in the brand tint, the
 * other member's on the left in white, system notes centred. Under the caller's own: the time and
 * a receipt tick. A message with scam or broker words carries the yellow warning for its recipient
 * (the API says which); one whose contact details were hidden tells its sender why.
 */
export function MessageBubble({
  message,
  me,
  otherName,
  onReport,
}: {
  message: Message;
  me: string;
  otherName: string;
  /** Reports this message (FR-CHAT-06). */
  onReport: (messageId: string) => void;
}) {
  const { t, locale } = useT();
  // Pehli Mulaqat changes and system events: notes in the middle (a proposal itself is a card,
  // drawn by the chat screen).
  const event = typeof message.metadata.event === 'string' ? message.metadata.event : '';
  if (message.kind === 'meetup' || (message.kind === 'system' && event)) {
    const mine = message.senderId === me;
    const keys: Record<string, MessageKey> = {
      proposed: mine ? 'meetup.note.youProposed' : 'meetup.note.theyProposed',
      accepted: mine ? 'meetup.note.youAccepted' : 'meetup.note.theyAccepted',
      declined: mine ? 'meetup.note.youDeclined' : 'meetup.note.theyDeclined',
      cancelled: mine ? 'meetup.note.youCancelled' : 'meetup.note.theyCancelled',
      checked_in: mine ? 'meetup.note.youCheckedIn' : 'meetup.note.theyCheckedIn',
      meetup_unanswered: 'meetup.note.unanswered',
      decision_open: 'meetup.note.decisionOpen',
      rishta_pakka: 'meetup.note.rishtaPakka',
    };
    const key = keys[event];
    if (key)
      return (
        <Text
          style={[textStyle('caption', locale), styles.system]}
          testID={`message-${message.id}`}
        >
          {t(key, { name: otherName })}
        </Text>
      );
  }
  // A share (FR-CHAT-03, FR-LST-06): a note in the middle, never a bubble.
  if (message.kind === 'contact_share') {
    const mine = message.senderId === me;
    const key =
      event === 'address_shared'
        ? mine
          ? 'chat.share.note.youAddress'
          : 'chat.share.note.theirAddress'
        : event === 'address_requested'
          ? mine
            ? 'chat.share.note.youRequest'
            : 'chat.share.note.theirRequest'
          : event === 'number_shared'
            ? mine
              ? 'chat.share.note.youNumber'
              : 'chat.share.note.theirNumber'
            : event === 'room_shared'
              ? mine
                ? 'chat.share.note.youRoom'
                : 'chat.share.note.theirRoom'
              : null;
    if (key === null)
      return (
        <Text
          style={[textStyle('caption', locale), styles.system]}
          testID={`message-${message.id}`}
        >
          {t('rishtas.update')}
        </Text>
      );
    return (
      <Text style={[textStyle('caption', locale), styles.system]} testID={`message-${message.id}`}>
        {t(key, { name: otherName })}
      </Text>
    );
  }
  if (message.kind === 'system' || message.senderId === null)
    return (
      <Text style={[textStyle('caption', locale), styles.system]} testID={`message-${message.id}`}>
        {message.body ?? t('rishtas.update')}
      </Text>
    );
  const mine = message.senderId === me;
  const report =
    mine || message.deleted ? null : (
      <Pressable
        onPress={() => onReport(message.id)}
        accessibilityRole="button"
        hitSlop={12}
        testID={`report-${message.id}`}
      >
        <Text style={[textStyle('caption', locale), styles.muted]}>
          {t('moderation.reportMessage')}
        </Text>
      </Pressable>
    );
  if (message.kind === 'image' && !message.deleted)
    return (
      <View
        style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}
        testID={`message-${message.id}`}
      >
        <View style={[styles.bubble, styles.photoBubble, mine ? styles.mine : styles.theirs]}>
          <ChatPhoto
            url={typeof message.metadata.url === 'string' ? message.metadata.url : null}
            width={Number(message.metadata.width) || 1}
            height={Number(message.metadata.height) || 1}
            label={mine ? t('chat.photo.mine') : t('chat.photo.label', { name: otherName })}
            testID={`photo-${message.id}`}
          />
          <Meta time={message.createdAt} receipt={mine ? receiptOf(message) : null} />
        </View>
        {report}
      </View>
    );
  return (
    <View
      style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}
      testID={`message-${message.id}`}
    >
      <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
        <Text
          style={[textStyle('bodyLg', locale), message.deleted ? styles.deleted : styles.text]}
          selectable={!message.deleted}
        >
          {message.deleted ? t('chat.deleted') : message.body}
        </Text>
        <Meta time={message.createdAt} receipt={mine ? receiptOf(message) : null} />
      </View>
      {message.warning ? (
        <View style={styles.warning} testID={`warning-${message.id}`} accessibilityRole="alert">
          <WarningCircle size={18} color={theme.semantic.status.pending.fg} weight="fill" />
          <Text style={[textStyle('caption', locale), styles.warningText]}>
            {t('chat.warning')}
          </Text>
        </View>
      ) : null}
      {report}
      {message.masked ? (
        <View style={styles.note} testID={`masked-${message.id}`}>
          <LockSimple size={14} color={theme.color.text.secondary} />
          <Text style={[textStyle('caption', locale), styles.muted]}>{t('chat.masked')}</Text>
        </View>
      ) : null}
    </View>
  );
}

const PHOTO_MAX = 220;

/**
 * A photo in the chat (FR-CHAT-02): scaled to fit, tap to see it full screen. Its link lasts an
 * hour (the chat reloads it); without one it says the photo cannot be shown.
 */
function ChatPhoto({
  url,
  width,
  height,
  label,
  testID,
}: {
  url: string | null;
  width: number;
  height: number;
  label: string;
  testID: string;
}) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(false);
  const scale = Math.min(PHOTO_MAX / width, PHOTO_MAX / height, 1);
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
  if (!url)
    return (
      <View style={[styles.photoMissing, size]} testID={testID}>
        <ImageSquare size={28} color={theme.color.text.secondary} />
        <Text style={[textStyle('caption', locale), styles.muted]}>
          {t('chat.photo.unavailable')}
        </Text>
      </View>
    );
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={label}
        testID={testID}
      >
        <Image
          source={{ uri: url }}
          style={[styles.photo, size]}
          accessibilityIgnoresInvertColors
        />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.viewer}>
          <Image
            source={{ uri: url }}
            style={styles.viewerImage}
            resizeMode="contain"
            accessibilityLabel={label}
          />
          <Pressable
            onPress={() => setOpen(false)}
            accessibilityRole="button"
            accessibilityLabel={t('chat.photo.close')}
            style={styles.viewerClose}
            testID="photo-viewer-close"
          >
            <X size={24} color={theme.color.white} />
          </Pressable>
        </View>
      </Modal>
    </>
  );
}

/** A message the app is still sending, or failed to (tap to retry). */
export function PendingBubble({
  pending,
  onRetry,
}: {
  pending: PendingMessage;
  onRetry: () => void;
}) {
  const { t, locale } = useT();
  const failed = pending.status === 'failed';
  return (
    <View style={[styles.row, styles.rowMine]} testID={`pending-${pending.clientId}`}>
      <Pressable
        disabled={!failed}
        onPress={onRetry}
        accessibilityRole={failed ? 'button' : undefined}
        accessibilityLabel={`${pending.image ? t('chat.photo.mine') : pending.body}. ${
          failed ? t('chat.failed') : pending.image ? t('chat.photo.sending') : t('chat.sending')
        }`}
        style={[
          styles.bubble,
          styles.mine,
          pending.image && styles.photoBubble,
          failed && styles.failedBubble,
        ]}
      >
        {pending.image ? (
          <Image
            source={{ uri: pending.image.uri }}
            style={[styles.photo, styles.pendingPhoto]}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <Text style={[textStyle('bodyLg', locale), styles.text]}>{pending.body}</Text>
        )}
        <Meta time={pending.createdAt} receipt={failed ? 'failed' : 'sending'} />
      </Pressable>
      {failed ? (
        <Text style={[textStyle('caption', locale), styles.failed]}>{t('chat.failed')}</Text>
      ) : null}
    </View>
  );
}

function Meta({ time, receipt }: { time: string; receipt: Receipt | null }) {
  const { t, locale } = useT();
  const label =
    receipt === 'sent' || receipt === 'delivered' || receipt === 'read'
      ? t(`chat.receipt.${receipt}`)
      : receipt === 'sending'
        ? t('chat.sending')
        : undefined;
  return (
    <View
      style={styles.meta}
      accessible
      accessibilityLabel={[messageTime(time, locale), label].filter(Boolean).join(', ')}
    >
      <Text style={[textStyle('caption', locale), styles.muted]}>{messageTime(time, locale)}</Text>
      {receipt === 'sending' ? <Clock size={14} color={theme.color.text.secondary} /> : null}
      {receipt === 'sent' ? <Check size={14} color={theme.color.text.secondary} /> : null}
      {receipt === 'delivered' ? <Checks size={14} color={theme.color.text.secondary} /> : null}
      {receipt === 'read' ? (
        <Checks size={14} color={theme.color.brand.primary} weight="bold" />
      ) : null}
    </View>
  );
}

// react-native-web only: native Text already breaks long words.
const WRAP_ANYWHERE = (Platform.OS === 'web' ? { wordBreak: 'break-word' } : {}) as object;

const styles = StyleSheet.create({
  row: { maxWidth: '82%', gap: theme.space['1'], marginVertical: theme.space['1'] },
  rowMine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  rowTheirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: {
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.space['3'],
    paddingVertical: theme.space['2'],
    gap: theme.space['1'],
  },
  mine: {
    backgroundColor: theme.color.brand.primarySubtle,
    borderBottomRightRadius: theme.radius.sm,
  },
  theirs: {
    backgroundColor: theme.color.bg.surface,
    borderBottomLeftRadius: theme.radius.sm,
    ...theme.elevation['1'],
  },
  failedBubble: { borderWidth: 1, borderColor: theme.semantic.status.error.fg },
  // A long unbroken run (a pasted link) wraps instead of running off the screen.
  text: { color: theme.color.text.primary, flexShrink: 1, ...WRAP_ANYWHERE },
  deleted: { color: theme.color.text.secondary, fontStyle: 'italic' },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['1'],
    alignSelf: 'flex-end',
  },
  muted: { color: theme.color.text.secondary },
  system: {
    alignSelf: 'center',
    textAlign: 'center',
    color: theme.color.text.secondary,
    marginVertical: theme.space['2'],
  },
  warning: {
    flexDirection: 'row',
    gap: theme.space['2'],
    alignItems: 'flex-start',
    backgroundColor: theme.semantic.status.pending.bg,
    borderRadius: theme.radius.md,
    padding: theme.space['3'],
  },
  warningText: { color: theme.semantic.status.pending.fg, flexShrink: 1 },
  note: { flexDirection: 'row', gap: theme.space['1'], alignItems: 'center' },
  failed: { color: theme.semantic.status.error.fg },
  photoBubble: { paddingHorizontal: theme.space['1'], paddingTop: theme.space['1'] },
  photo: { borderRadius: theme.radius.md, backgroundColor: theme.color.bg.app },
  pendingPhoto: { width: 160, height: 160, opacity: 0.6 },
  photoMissing: {
    minWidth: 160,
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['2'],
    padding: theme.space['3'],
  },
  viewer: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerImage: { width: '100%', height: '80%' },
  viewerClose: {
    position: 'absolute',
    top: theme.space['8'],
    right: theme.space['4'],
    width: 48,
    height: 48,
    borderRadius: theme.radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
});
