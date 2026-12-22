'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  messageTime,
  CHAT_POLL_MS,
  MESSAGE_MAX_CHARS,
  mergeHomeMessages,
} from '@flatrimony/client';
import { type MessageKey } from '@flatrimony/i18n';
import type { HomeMessage, Me, Stay } from '@flatrimony/shared';
import { useT } from '../../lib/client/app-context';
import {
  fetchHomeChat,
  refreshStay,
  sendHomeMessage,
  STAY_UNREADABLE,
} from '../../lib/client/stay';
import { ReportDialog } from '../chat/ChatActions';
import { MemberShell } from '../member/MemberShell';
import { Notice } from '../ui';
import { StayUnreadable } from './pieces';

export function HomeChatScreen() {
  return <MemberShell>{(me) => <HomeChat me={me} />}</MemberShell>;
}

type Outgoing = { clientId: string; key: string; body: string };

/**
 * The home chat on the website (FR-CHAT-10; docs/06 §8.14), as on Android: one conversation for
 * everyone living in the stay, seen from the day each joined; leaving ends it for them. New
 * messages are fetched every few seconds while the page is in front (no Realtime on the website:
 * the browser holds no token).
 */
function HomeChat({ me }: { me: Me }) {
  const { t, locale } = useT();
  const [stay, setStay] = useState<Stay | null | undefined>(undefined);
  const [messages, setMessages] = useState<HomeMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  // The cursor to earlier messages comes from the first page only; later polls never bring it back
  // once "Show earlier messages" reached the start.
  const paged = useRef(false);
  const [unreadable, setUnreadable] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState<Outgoing | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [reporting, setReporting] = useState<HomeMessage | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);

  const refresh = useCallback(async (stayId: string) => {
    const res = await fetchHomeChat(stayId);
    if (!res.ok) return setProblem('homeChat.loadError');
    setProblem((p) => (p === 'homeChat.loadError' ? null : p));
    setMessages((m) => mergeHomeMessages(m, res.data.data));
    if (!paged.current) {
      paged.current = true;
      setOlder(res.data.page.nextCursor);
    }
  }, []);

  const open = useCallback(() => {
    void refreshStay().then((s) => {
      if (s === STAY_UNREADABLE) return setUnreadable(true);
      setUnreadable(false);
      setStay(s);
      if (s) void refresh(s.id);
    });
  }, [refresh]);
  useEffect(open, [open]);

  useEffect(() => {
    if (!stay) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(stay.id);
    }, CHAT_POLL_MS);
    return () => clearInterval(timer);
  }, [stay, refresh]);

  // Newest at the bottom; stays there while the member is reading the latest.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const loadOlder = async () => {
    if (!stay || !older) return;
    atBottom.current = false;
    const res = await fetchHomeChat(stay.id, older);
    if (!res.ok) return setProblem('homeChat.loadError');
    setMessages((m) => mergeHomeMessages(m, res.data.data));
    setOlder(res.data.page.nextCursor);
  };

  const deliver = async (m: Outgoing) => {
    if (!stay) return;
    setSending(m);
    setProblem(null);
    const res = await sendHomeMessage(stay.id, m);
    if (res.ok) {
      atBottom.current = true;
      setMessages((all) => mergeHomeMessages(all, [res.data]));
      setSending(null);
      return;
    }
    setProblem(res.code === 'move_in.not_active' ? 'homeChat.ended' : 'homeChat.error');
    // Kept, so Send tries it again with the same ids (the API answers a repeat once).
    setDraft(m.body);
  };

  const send = () => {
    const body = draft.trim();
    if (!body || !stay) return;
    const m =
      sending && sending.body === body
        ? sending
        : { clientId: crypto.randomUUID(), key: crypto.randomUUID(), body };
    setDraft('');
    void deliver(m);
  };

  const active = stay?.status === 'active';
  const ordered = [...messages].reverse();

  return (
    <div className="chat home-chat">
      <header className="chat-head">
        <Link className="back-link" href={`/${locale}/ghar`}>
          <span aria-hidden="true">←</span>
          <span className="visually-hidden">{t('common.back')}</span>
        </Link>
        <div className="chat-who-text">
          <h1 className="h3">{t('homeChat.title')}</h1>
          <p className="muted small">{t('homeChat.only')}</p>
        </div>
      </header>
      <ol
        className="messages"
        ref={list}
        tabIndex={0}
        aria-label={t('homeChat.title')}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        data-testid="home-chat-list"
      >
        {stay === undefined && !unreadable ? (
          <li className="msg-note" role="status">
            {t('state.loading')}
          </li>
        ) : null}
        {older ? (
          <li className="center">
            <button type="button" className="btn btn-text" onClick={() => void loadOlder()}>
              {t('homeChat.older')}
            </button>
          </li>
        ) : null}
        {unreadable && stay === undefined ? (
          <li>
            <StayUnreadable onRetry={open} />
          </li>
        ) : null}
        {stay === null ? (
          <li className="chat-empty">
            <p className="muted" data-testid="home-chat-none">
              {t('stay.empty')}
            </p>
          </li>
        ) : null}
        {stay && ordered.length === 0 ? (
          <li className="chat-empty">
            <p className="muted">{t('homeChat.empty')}</p>
          </li>
        ) : null}
        {ordered.map((m) => {
          const mine = m.senderId !== null && m.senderId === me.id;
          return (
            <li
              key={m.id}
              className={mine ? 'msg msg-mine' : 'msg msg-theirs'}
              data-testid={`home-message-${m.id}`}
            >
              <div className="bubble">
                {!mine ? <p className="sender">{m.senderName ?? t('homeChat.someone')}</p> : null}
                <p>{m.body}</p>
                <span className="msg-meta">{messageTime(m.createdAt, locale)}</span>
              </div>
              {!mine && m.senderId ? (
                <button
                  type="button"
                  className="icon-button msg-report"
                  aria-label={t('homeChat.report', { name: m.senderName ?? t('homeChat.someone') })}
                  onClick={() => setReporting(m)}
                  data-testid={`home-report-${m.id}`}
                >
                  <span aria-hidden="true">⚑</span>
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
      {reporting?.senderId ? (
        <ReportDialog
          open
          name={reporting.senderName ?? t('homeChat.someone')}
          otherId={reporting.senderId}
          target={{ type: 'message', id: reporting.id }}
          blockByDefault={false}
          onClose={() => setReporting(null)}
          onBlocked={() => setReporting(null)}
        />
      ) : null}
      <div className="chat-foot">
        {problem ? <Notice tone="error">{t(problem)}</Notice> : null}
        {stay && !active ? (
          <p className="muted" data-testid="home-chat-ended">
            {t('homeChat.ended')}
          </p>
        ) : stay ? (
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <label className="composer-field">
              <span className="visually-hidden">{t('homeChat.placeholder')}</span>
              <textarea
                value={draft}
                rows={1}
                maxLength={MESSAGE_MAX_CHARS}
                placeholder={t('homeChat.placeholder')}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
                data-testid="home-chat-input"
              />
            </label>
            <button
              type="submit"
              className="send"
              aria-label={t('homeChat.send')}
              disabled={!draft.trim()}
              data-testid="home-chat-send"
            >
              <span aria-hidden="true">➤</span>
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
