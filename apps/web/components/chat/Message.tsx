'use client';

import { useState } from 'react';
import { messageTime, receiptOf, type Receipt } from '@flatrimony/client';
import { type MessageKey } from '@flatrimony/i18n';
import type { Message } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import type { WebPending } from '../../lib/client/useChat';
import { Modal } from '../member/Modal';

/**
 * One message (docs/06 §8.9; FR-CHAT-02, 05), as on Android: the caller's on the right in the
 * brand tint, the other member's on the left, notes in the middle. Under the caller's own: the
 * time and a receipt. A message with scam or broker words carries the warning for its recipient;
 * one whose contact details were hidden tells its sender why.
 */
export function MessageItem({
  message,
  me,
  otherName,
  onReport,
}: {
  message: Message;
  me: string;
  otherName: string;
  onReport: (messageId: string) => void;
}) {
  const { t } = useT();
  const mine = message.senderId === me;
  const event = typeof message.metadata.event === 'string' ? message.metadata.event : '';
  const note = (text: string) => (
    <li className="msg-note" data-testid={`message-${message.id}`}>
      {text}
    </li>
  );
  if (message.kind === 'meetup' || (message.kind === 'system' && event)) {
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
    if (key) return note(t(key, { name: otherName }));
  }
  if (message.kind === 'contact_share') {
    const keys: Record<string, MessageKey> = {
      address_shared: mine ? 'chat.share.note.youAddress' : 'chat.share.note.theirAddress',
      address_requested: mine ? 'chat.share.note.youRequest' : 'chat.share.note.theirRequest',
      number_shared: mine ? 'chat.share.note.youNumber' : 'chat.share.note.theirNumber',
      room_shared: mine ? 'chat.share.note.youRoom' : 'chat.share.note.theirRoom',
    };
    const key = keys[event];
    return note(key ? t(key, { name: otherName }) : t('rishtas.update'));
  }
  if (message.kind === 'system' || message.senderId === null)
    return note(message.body ?? t('rishtas.update'));

  return (
    <li className={mine ? 'msg msg-mine' : 'msg msg-theirs'} data-testid={`message-${message.id}`}>
      <div className="bubble">
        {message.kind === 'image' && !message.deleted ? (
          <ChatPhoto
            url={typeof message.metadata.url === 'string' ? message.metadata.url : null}
            label={mine ? t('chat.photo.mine') : t('chat.photo.label', { name: otherName })}
            testId={`photo-${message.id}`}
          />
        ) : (
          <p className={message.deleted ? 'deleted' : undefined}>
            {message.deleted ? t('chat.deleted') : message.body}
          </p>
        )}
        <Meta time={message.createdAt} receipt={mine ? receiptOf(message) : null} />
      </div>
      {message.warning ? (
        <p className="msg-warning" role="note" data-testid={`warning-${message.id}`}>
          {t('chat.warning')}
        </p>
      ) : null}
      {!mine && !message.deleted ? (
        <button
          type="button"
          className="msg-report"
          onClick={() => onReport(message.id)}
          data-testid={`report-${message.id}`}
        >
          {t('moderation.reportMessage')}
        </button>
      ) : null}
      {message.masked ? (
        <p className="muted small" data-testid={`masked-${message.id}`}>
          {t('chat.masked')}
        </p>
      ) : null}
    </li>
  );
}

/** A photo in the chat: a click shows it large. Its link lasts an hour (the chat reloads it). */
function ChatPhoto({ url, label, testId }: { url: string | null; label: string; testId: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  if (!url)
    return (
      <p className="muted small" data-testid={testId}>
        {t('chat.photo.unavailable')}
      </p>
    );
  return (
    <>
      <button
        type="button"
        className="photo-button"
        onClick={() => setOpen(true)}
        data-testid={testId}
      >
        <img src={url} alt={label} className="chat-photo" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} label={label} testId="photo-viewer">
        <img src={url} alt={label} className="viewer-photo" />
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
          {t('chat.photo.close')}
        </button>
      </Modal>
    </>
  );
}

/** A message the browser is still sending, or failed to (a click sends it again). */
export function PendingItem({ pending, onRetry }: { pending: WebPending; onRetry: () => void }) {
  const { t } = useT();
  const failed = pending.status === 'failed';
  const content = pending.image ? (
    <img src={pending.image.uri} alt={t('chat.photo.mine')} className="chat-photo pending-photo" />
  ) : (
    <p>{pending.body}</p>
  );
  return (
    <li className="msg msg-mine" data-testid={`pending-${pending.clientId}`}>
      {failed ? (
        <button type="button" className="bubble bubble-failed" onClick={onRetry}>
          {content}
          <span className="msg-meta">{t('chat.failed')}</span>
        </button>
      ) : (
        <div className="bubble">
          {content}
          <Meta time={pending.createdAt} receipt="sending" />
        </div>
      )}
    </li>
  );
}

function Meta({ time, receipt }: { time: string; receipt: Receipt | null }) {
  const { t, locale } = useT();
  const label =
    receipt === 'sent' || receipt === 'delivered' || receipt === 'read'
      ? t(`chat.receipt.${receipt}`)
      : receipt === 'sending'
        ? t('chat.sending')
        : null;
  const tick = receipt === 'sending' ? '…' : receipt === 'sent' ? '✓' : receipt ? '✓✓' : null;
  return (
    <span className="msg-meta">
      {messageTime(time, locale)}
      {tick ? (
        <span
          className={receipt === 'read' ? 'tick tick-read' : 'tick'}
          data-receipt={receipt ?? undefined}
        >
          <span aria-hidden="true"> {tick}</span>
          {label ? <span className="visually-hidden">, {label}</span> : null}
        </span>
      ) : null}
    </span>
  );
}
