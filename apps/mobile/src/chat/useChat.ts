/**
 * One chat's state (T5.3; FR-CHAT-02): the match, its messages newest first, messages being sent,
 * and read receipts.
 *
 * Fresh without a refresh button: Supabase Realtime tells the app a row of this chat changed (RLS
 * lets only the two members hear it), and the app then asks the API for the newest page, which
 * also applies the content rules (warnings, masking) and marks messages delivered. Where Realtime
 * is not running (the local stack, CI) or drops, the chat checks every few seconds instead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  CHAT_POLL_MS,
  mergeMessages,
  newestUnreadFromOther,
  settlePending,
  type PendingMessage,
  type SendProblem,
} from '@flatrimony/client';
import type { MatchDetail, Message } from '@flatrimony/shared';
import { supabase } from '../supabase';
import {
  fetchMatch,
  fetchMessages,
  markRead,
  newClientIds,
  sendMessage,
  uploadChatPhoto,
} from './api';

type Locale = 'en' | 'hi';

export interface ChatState {
  match: MatchDetail | null;
  messages: Message[];
  pending: PendingMessage[];
  status: 'loading' | 'ready' | 'gone' | 'error';
  hasOlder: boolean;
}

/** Realtime is "live" once subscribed; until then (or after a drop) the chat polls. */
const SLOW_POLL_MS = 30_000;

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
  const live = useRef(false);
  const focused = useRef(true);
  const lastRead = useRef<string | null>(null);
  // One refresh at a time; asks made meanwhile (Realtime sends one event per changed row) are
  // folded into a single follow-up.
  const refreshing = useRef(false);
  const again = useRef(false);
  // The app in front (not in the background or a hidden tab): only then are messages read.
  const [active, setActive] = useState(AppState.currentState === 'active');
  // Realtime topic per screen instance: a re-subscribe never reuses a channel that is leaving.
  const suffix = useRef(Math.random().toString(36).slice(2));

  const loadMatch = useCallback(async () => {
    const res = await fetchMatch(matchId, locale);
    if (res.ok)
      setState((s) =>
        // An ended chat (unmatched, FR-CHAT-07) keeps its header and says it ended; its messages
        // are gone for both members.
        res.data.status === 'closed'
          ? { ...s, match: res.data, messages: [], pending: [], status: 'ready', hasOlder: false }
          : { ...s, match: res.data },
      );
    else if (res.status === 404) setState((s) => ({ ...s, status: 'gone' }));
    return res.ok;
  }, [matchId, locale]);

  /** The newest page, merged in (receipts and deletions replace older copies). */
  const fetchNewest = useCallback(async () => {
    const res = await fetchMessages(matchId);
    if (!res.ok) {
      // 404: the chat ended (the match says so) or the match is gone (loadMatch says so).
      if (res.status === 404) void loadMatch();
      else setState((s) => ({ ...s, status: s.status === 'loading' ? 'error' : s.status }));
      return;
    }
    if (cursor.current === null) cursor.current = res.data.page.nextCursor;
    // The caller's own messages carry their client id: a pending copy whose send answer was lost
    // (a timeout after the API saved it) is settled by the message itself.
    const sent = new Set(
      res.data.data.map((m) => m.clientId).filter((id): id is string => id !== null),
    );
    setState((s) => ({
      ...s,
      status: 'ready',
      messages: mergeMessages(s.messages, res.data.data),
      pending: settlePending(s.pending, sent),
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

  // Realtime: any change to this chat's rows → fetch the newest page (and the match: its status).
  useEffect(() => {
    if (!supabase) return;
    const channel = supabase
      .channel(`chat:${matchId}:${suffix.current}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'messages', filter: `match_id=eq.${matchId}` },
        () => void refresh(),
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'matches', filter: `id=eq.${matchId}` },
        () => void loadMatch(),
      )
      .subscribe((status) => {
        live.current = status === 'SUBSCRIBED';
      });
    return () => {
      live.current = false;
      void supabase?.removeChannel(channel);
    };
  }, [matchId, refresh, loadMatch]);

  // Polling: every few seconds while Realtime is not live, slowly otherwise; paused in background.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let n = 0;
    const tick = () => {
      if (focused.current && AppState.currentState === 'active') {
        void refresh();
        // The match too, every other tick: its status and both members' verification (the
        // header, and the banners in place of the composer).
        if (n++ % 2 === 1) void loadMatch();
      }
      timer = setTimeout(tick, live.current ? SLOW_POLL_MS : CHAT_POLL_MS);
    };
    timer = setTimeout(tick, CHAT_POLL_MS);
    return () => clearTimeout(timer);
  }, [refresh, loadMatch]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setActive(next === 'active');
      if (next === 'active' && focused.current) void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // Read receipts: the other member's newest message, once, while the chat is in front and the
  // app is (a message fetched in the background is not read).
  useEffect(() => {
    const unread = newestUnreadFromOther(state.messages, me);
    if (!unread || unread.id === lastRead.current || !focused.current || !active) return;
    lastRead.current = unread.id;
    void markRead(matchId, unread.id).then(refresh);
  }, [state.messages, me, matchId, refresh, active]);

  const deliver = useCallback(
    async (sending: PendingMessage) => {
      let p = sending;
      setState((s) => ({
        ...s,
        pending: s.pending.map((q) =>
          q.clientId === p.clientId ? { ...q, status: 'sending' } : q,
        ),
      }));
      // A photo is uploaded once; a retry after that sends the same key again.
      if (p.image && !p.image.storageKey) {
        const up = await uploadChatPhoto(matchId, p.image.uri);
        if (!up.ok) {
          setState((s) => ({
            ...s,
            pending: s.pending.map((q) =>
              q.clientId === p.clientId ? { ...q, status: 'failed' } : q,
            ),
          }));
          if (up.problem.kind === 'reload') void loadMatch();
          on.problem(up.problem);
          return;
        }
        p = { ...p, image: { ...p.image, storageKey: up.storageKey } };
        const uploaded = p.image;
        setState((s) => ({
          ...s,
          pending: s.pending.map((q) =>
            q.clientId === p.clientId ? { ...q, image: uploaded } : q,
          ),
        }));
      }
      const res = await sendMessage(matchId, p);
      if (res.ok) {
        setState((s) => ({
          ...s,
          messages: mergeMessages(s.messages, [res.message]),
          pending: settlePending(s.pending, new Set([p.clientId])),
        }));
        return;
      }
      setState((s) => ({
        ...s,
        pending: s.pending.map((q) => (q.clientId === p.clientId ? { ...q, status: 'failed' } : q)),
      }));
      if (res.problem.kind === 'reload') void loadMatch();
      // A photo the API could not read says so, rather than "check your message".
      on.problem(
        p.image && res.problem.kind === 'failed' && res.problem.message === 'chat.errors.invalid'
          ? { kind: 'failed', message: 'chat.photo.errors.notPhoto' }
          : res.problem,
      );
    },
    [matchId, loadMatch, on],
  );

  /** FR-CHAT-02: a photo picked and saved on the device, shown at once and sent in the background. */
  const sendPhoto = useCallback(
    (uri: string) => {
      const p: PendingMessage = {
        ...newClientIds(),
        body: '',
        image: { uri },
        createdAt: new Date().toISOString(),
        status: 'sending',
      };
      setState((s) => ({ ...s, pending: [p, ...s.pending] }));
      void deliver(p);
    },
    [deliver],
  );

  const send = useCallback(
    (body: string) => {
      const p: PendingMessage = {
        ...newClientIds(),
        body,
        createdAt: new Date().toISOString(),
        status: 'sending',
      };
      setState((s) => ({ ...s, pending: [p, ...s.pending] }));
      void deliver(p);
    },
    [deliver],
  );

  /** Failed messages are sent again with the same ids (the API answers a repeat once). */
  const retry = useCallback(
    (clientId: string) => {
      // Only a failed one: a second tap while it is sending would send it twice at once.
      const p = state.pending.find((q) => q.clientId === clientId && q.status === 'failed');
      if (p) void deliver(p);
    },
    [state.pending, deliver],
  );

  const setFocused = useCallback(
    (value: boolean) => {
      focused.current = value;
      if (value) void refresh();
    },
    [refresh],
  );

  return { ...state, send, sendPhoto, retry, loadOlder, setFocused, reload: loadMatch };
}
