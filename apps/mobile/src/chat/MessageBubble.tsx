import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatTime, type MessageKey } from '@flatrimony/i18n';
import { receiptOf, type PendingMessage, type Receipt } from '@flatrimony/client';
import type { Message } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Check, Checks, Clock, LockSimple, WarningCircle } from '../ui/icons';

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
}: {
  message: Message;
  me: string;
  otherName: string;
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
      {message.masked ? (
        <View style={styles.note} testID={`masked-${message.id}`}>
          <LockSimple size={14} color={theme.color.text.secondary} />
          <Text style={[textStyle('caption', locale), styles.muted]}>{t('chat.masked')}</Text>
        </View>
      ) : null}
    </View>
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
        accessibilityLabel={`${pending.body}. ${failed ? t('chat.failed') : t('chat.sending')}`}
        style={[styles.bubble, styles.mine, failed && styles.failedBubble]}
      >
        <Text style={[textStyle('bodyLg', locale), styles.text]}>{pending.body}</Text>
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
      accessibilityLabel={[formatTime(time, locale), label].filter(Boolean).join(', ')}
    >
      <Text style={[textStyle('caption', locale), styles.muted]}>{formatTime(time, locale)}</Text>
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
});
