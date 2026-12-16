'use client';

/**
 * One chat's state on the website (T5.3; FR-CHAT-02), as the Android app's useChat: the match,
 * its messages newest first, messages being sent, and read receipts. The website has no Realtime
 * connection (the session stays in HttpOnly cookies, so the browser holds no token to subscribe
 * with): it asks for the newest page every few seconds while the tab is visible, and at once when
 * the tab comes back.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_POLL_MS,
  mergeMessages,
  newestUnreadFromOther,
  settlePending,
  type PendingMessage,
  type SendProblem,
} from '@flatrimony/client';
import type { MatchDetail, Message } from '@flatrimony/shared';
import {
  fetchMatch,
  fetchMessages,
  markRead,
  newClientIds,
  sendMessage,
  uploadChatPhoto,
} from './chat';

type Locale = 'en' | 'hi';

/** A message being sent with the picked file (the browser's own preview URL). */
export type WebPending = PendingMessage & { file?: File };

export interface ChatState {
  match: MatchDetail | null;
  messages: Message[];
  pending: WebPending[];
  status: 'loading' | 'ready' | 'gone' | 'error';
  hasOlder: boolean;
}

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

export function useChat(
  matchId: string,
  me: string,
  locale: Locale,
  on: { problem: (p: SendProblem) => void },
) {
  const [state, setState] = useState<ChatState>({
    match: null,
    messages: [],
    pending: [],
    status: 'loading',
    hasOlder: false,
  });
  const cursor = useRef<string | null>(null);
  const lastRead = useRef<string | null>(null);
  const refreshing = useRef(false);
  const again = useRef(false);
  const [shown, setShown] = useState(visible());

  const loadMatch = useCallback(async () => {
    const res = await fetchMatch(matchId, locale);
    if (res.ok)
      setState((s) =>
        // An ended chat keeps its header and says it ended; its messages are gone for both.
        res.data.status === 'closed'
          ? { ...s, match: res.data, messages: [], pending: [], status: 'ready', hasOlder: false }
          : { ...s, match: res.data },
      );
    else if (res.status === 404) setState((s) => ({ ...s, status: 'gone' }));
    else setState((s) => ({ ...s, status: s.match ? s.status : 'error' }));
    return res.ok;
  }, [matchId, locale]);

  const fetchNewest = useCallback(async () => {
    const res = await fetchMessages(matchId);
    if (!res.ok) {
      if (res.status === 404) void loadMatch();
      else setState((s) => ({ ...s, status: s.status === 'loading' ? 'error' : s.status }));
      return;
    }
    if (cursor.current === null) cursor.current = res.data.page.nextCursor;
    const sent = new Set(
      res.data.data.map((m) => m.clientId).filter((id): id is string => id !== null),
    );
    setState((s) => ({
      ...s,
      status: 'ready',
      messages: mergeMessages(s.messages, res.data.data),
      pending: settlePending(s.pending, sent) as WebPending[],
      hasOlder: s.messages.length === 0 ? res.data.page.hasMore : s.hasOlder,
    }));
  }, [matchId, loadMatch]);

  const refresh = useCallback(async () => {
    if (refreshing.current) {
      again.current = true;
      return;
    }
    refreshing.current = true;
    try {
      do {
        again.current = false;
        await fetchNewest();
      } while (again.current);
    } finally {
      refreshing.current = false;
    }
  }, [fetchNewest]);

  const loadOlder = useCallback(async () => {
    if (!cursor.current) return;
    const res = await fetchMessages(matchId, cursor.current);
    if (!res.ok) return;
    cursor.current = res.data.page.nextCursor;
    setState((s) => ({
      ...s,
      messages: mergeMessages(s.messages, res.data.data),
      hasOlder: res.data.page.hasMore,
    }));
  }, [matchId]);

  useEffect(() => {
    cursor.current = null;
    void Promise.all([loadMatch(), refresh()]);
  }, [loadMatch, refresh]);

  // Every few seconds while the tab is visible; the match too, every other time.
  useEffect(() => {
    let n = 0;
    const timer = setInterval(() => {
      if (!visible()) return;
      void refresh();
      if (n++ % 2 === 1) void loadMatch();
    }, CHAT_POLL_MS);
    const onVisible = () => {
      setShown(visible());
      if (visible()) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, loadMatch]);

  // Read receipts: the other member's newest message, once, while the tab is visible.
  useEffect(() => {
    const unread = newestUnreadFromOther(state.messages, me);
    if (!unread || unread.id === lastRead.current || !shown) return;
    lastRead.current = unread.id;
    void markRead(matchId, unread.id).then(refresh);
  }, [state.messages, me, matchId, refresh, shown]);

  const patch = (clientId: string, change: Partial<WebPending>) =>
    setState((s) => ({
      ...s,
      pending: s.pending.map((q) => (q.clientId === clientId ? { ...q, ...change } : q)),
    }));

  const deliver = useCallback(
    async (sending: WebPending) => {
      let p = sending;
      patch(p.clientId, { status: 'sending' });
      // A photo is uploaded once; a retry after that sends the same key again.
      if (p.image && !p.image.storageKey && p.file) {
        const up = await uploadChatPhoto(matchId, p.file);
        if (!up.ok) {
          patch(p.clientId, { status: 'failed' });
          if (up.problem.kind === 'reload') void loadMatch();
          on.problem(up.problem);
          return;
        }
        p = { ...p, image: { ...p.image, storageKey: up.storageKey } };
        patch(p.clientId, { image: p.image });
      }
      const res = await sendMessage(matchId, p);
      if (res.ok) {
        setState((s) => ({
          ...s,
          messages: mergeMessages(s.messages, [res.message]),
          pending: settlePending(s.pending, new Set([p.clientId])) as WebPending[],
        }));
        if (p.image) URL.revokeObjectURL(p.image.uri);
        return;
      }
      patch(p.clientId, { status: 'failed' });
      if (res.problem.kind === 'reload') void loadMatch();
      on.problem(
        p.image && res.problem.kind === 'failed' && res.problem.message === 'chat.errors.invalid'
          ? { kind: 'failed', message: 'chat.photo.errors.notPhoto' }
          : res.problem,
      );
    },
    [matchId, loadMatch, on],
  );

  const add = useCallback(
    (p: WebPending) => {
      setState((s) => ({ ...s, pending: [p, ...s.pending] }));
      void deliver(p);
    },
    [deliver],
  );

  const send = useCallback(
    (body: string) =>
      add({ ...newClientIds(), body, createdAt: new Date().toISOString(), status: 'sending' }),
    [add],
  );

  /** FR-CHAT-02: a photo the member picked, shown at once and sent in the background. */
  const sendPhoto = useCallback(
    (file: File) =>
      add({
        ...newClientIds(),
        body: '',
        image: { uri: URL.createObjectURL(file) },
        file,
        createdAt: new Date().toISOString(),
        status: 'sending',
      }),
    [add],
  );

  /** Failed messages are sent again with the same ids (the API answers a repeat once). */
  const retry = useCallback(
    (clientId: string) => {
      const p = state.pending.find((q) => q.clientId === clientId && q.status === 'failed');
      if (p) void deliver(p);
    },
    [state.pending, deliver],
  );

  return { ...state, send, sendPhoto, retry, loadOlder, reload: loadMatch, refresh };
}
