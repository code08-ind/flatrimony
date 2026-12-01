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
import { fetchMatch, fetchMessages, markRead, newClientIds, sendMessage } from './api';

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

  const loadMatch = useCallback(async () => {
    const res = await fetchMatch(matchId, locale);
    if (res.ok) setState((s) => ({ ...s, match: res.data }));
    else if (res.status === 404) setState((s) => ({ ...s, status: 'gone' }));
    return res.ok;
  }, [matchId, locale]);

  /** The newest page, merged in (receipts and deletions replace older copies). */
  const refresh = useCallback(async () => {
    const res = await fetchMessages(matchId);
    if (!res.ok) {
      setState((s) =>
        res.status === 404
          ? { ...s, status: 'gone' }
          : { ...s, status: s.status === 'loading' ? 'error' : s.status },
      );
      return;
    }
    if (cursor.current === null) cursor.current = res.data.page.nextCursor;
    setState((s) => ({
      ...s,
      status: 'ready',
      messages: mergeMessages(s.messages, res.data.data),
      hasOlder: s.messages.length === 0 ? res.data.page.hasMore : s.hasOlder,
    }));
  }, [matchId]);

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
      .channel(`chat:${matchId}`)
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
    const tick = () => {
      if (focused.current && AppState.currentState === 'active') void refresh();
      timer = setTimeout(tick, live.current ? SLOW_POLL_MS : CHAT_POLL_MS);
    };
    timer = setTimeout(tick, CHAT_POLL_MS);
    return () => clearTimeout(timer);
  }, [refresh]);

  // Read receipts: the other member's newest message, once, while the chat is in front.
  useEffect(() => {
    const unread = newestUnreadFromOther(state.messages, me);
    if (!unread || unread.id === lastRead.current || !focused.current) return;
    lastRead.current = unread.id;
    void markRead(matchId, unread.id).then(refresh);
  }, [state.messages, me, matchId, refresh]);

  const deliver = useCallback(
    async (p: PendingMessage) => {
      setState((s) => ({
        ...s,
        pending: s.pending.map((q) =>
          q.clientId === p.clientId ? { ...q, status: 'sending' } : q,
        ),
      }));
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
      on.problem(res.problem);
    },
    [matchId, loadMatch, on],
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
      const p = state.pending.find((q) => q.clientId === clientId);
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

  return { ...state, send, retry, loadOlder, setFocused, reload: loadMatch };
}
