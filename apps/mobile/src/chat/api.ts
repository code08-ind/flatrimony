/**
 * The chat calls (docs/05 §8.9–8.10): the Rishtas list, one match, its messages, sending and read
 * receipts. Each answers with parsed data or why not; nothing here decides what the screen shows.
 */
import { randomUUID } from 'expo-crypto';
import { sendProblem, type SendProblem } from '@flatrimony/client';
import { MatchDetail, MatchPage, Message, MessagePage, SharingState } from '@flatrimony/shared';
import { api, NetworkError } from '../api';

type Locale = 'en' | 'hi';
type Failure = { ok: false; status: number | 'network' };

async function get<T>(
  path: string,
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  locale?: Locale,
): Promise<{ ok: true; data: T } | Failure> {
  try {
    const res = await api(path, locale ? { locale } : {});
    const parsed = schema.safeParse(res.body);
    if (res.status !== 200 || !parsed.success) return { ok: false, status: res.status };
    return { ok: true, data: parsed.data };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, status: 'network' };
    throw err;
  }
}

export const fetchMatches = (cursor?: string) =>
  get(`/matches${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, MatchPage);

export const fetchMatch = (matchId: string, locale: Locale) =>
  get(`/matches/${matchId}`, MatchDetail, locale);

export const fetchMessages = (matchId: string, cursor?: string) =>
  get(
    `/matches/${matchId}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    MessagePage,
  );

export type SendResult = { ok: true; message: Message } | { ok: false; problem: SendProblem };

/** One send. A retry of the same message reuses its client id and key, so it lands once. */
export async function sendMessage(
  matchId: string,
  pending: { clientId: string; key: string; body: string },
): Promise<SendResult> {
  try {
    const res = await api(`/matches/${matchId}/messages`, {
      method: 'POST',
      body: { clientId: pending.clientId, kind: 'text', body: pending.body },
      idempotencyKey: pending.key,
    });
    const parsed = Message.safeParse(res.body);
    if ((res.status === 201 || res.status === 200) && parsed.success)
      return { ok: true, message: parsed.data };
    return { ok: false, problem: sendProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: sendProblem('network') };
    throw err;
  }
}

/** Read receipts up to and including that message (the other member's). Best effort. */
export async function markRead(matchId: string, upToMessageId: string): Promise<void> {
  try {
    await api(`/matches/${matchId}/read`, { method: 'POST', body: { upToMessageId } });
  } catch {
    // The next open marks it.
  }
}

export const newClientIds = () => ({ clientId: randomUUID(), key: randomUUID() });

/** What each member shared in this chat, and what that reveals (FR-CHAT-03, FR-LST-06). */
export const fetchSharing = (matchId: string) => get(`/matches/${matchId}/sharing`, SharingState);

/** "Share my number", or the owner sharing the flat's address. The new state, or why not. */
export async function share(
  matchId: string,
  what: 'contact' | 'address' | 'request',
): Promise<{ ok: true; state: SharingState } | { ok: false; problem: SendProblem }> {
  try {
    const path = { contact: 'contact-share', address: 'address-share', request: 'address-request' }[
      what
    ];
    const res = await api(`/matches/${matchId}/${path}`, { method: 'POST' });
    const parsed = SharingState.safeParse(res.body);
    if ((res.status === 200 || res.status === 201) && parsed.success)
      return { ok: true, state: parsed.data };
    const code = (res.body as { code?: string } | null)?.code;
    if (code === 'listing.incomplete')
      return { ok: false, problem: { kind: 'failed', message: 'chat.share.noAddress' } };
    return { ok: false, problem: sendProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: sendProblem('network') };
    throw err;
  }
}
