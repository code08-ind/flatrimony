/**
 * Chat (T5.3; FR-CHAT-01, 02, 05; docs/06 §8.9): the client logic shared by the Android app and the
 * web app. The API decides what a member may see and send; this decides how the screen shows it.
 */
import type { MessageKey } from '@flatrimony/i18n';
import type { MatchSummary, Message } from '@flatrimony/shared';

/** A message the app is still sending (or failed to): shown at once, replaced by the real one. */
export interface PendingMessage {
  clientId: string;
  /** The Idempotency-Key of the first attempt: a retry is answered once (docs/05 §6.1). */
  key: string;
  body: string;
  /**
   * A photo (FR-CHAT-02): the picked file on the device, and once uploaded the key the API gave
   * (a retry sends that key again rather than uploading twice).
   */
  image?: { uri: string; storageKey?: string };
  createdAt: string;
  status: 'sending' | 'failed';
}

export type Receipt = 'sending' | 'failed' | 'sent' | 'delivered' | 'read';

/** The tick under a message the caller sent (docs/06 §8.9; FR-CHAT-02). */
export const receiptOf = (m: Message): Receipt =>
  m.readAt ? 'read' : m.deliveredAt ? 'delivered' : 'sent';

/** How far a copy of a message has got: answers can arrive out of order. */
const progress = (m: Message) => (m.deleted ? 3 : m.readAt ? 2 : m.deliveredAt ? 1 : 0);

/**
 * Messages newest first, one per id. Of two copies of a message (a page, a send's answer, a
 * refresh), the one further along wins (deleted, then read, then delivered), so a late answer
 * never takes a receipt back; on a tie the incoming copy wins.
 */
export function mergeMessages(
  current: readonly Message[],
  incoming: readonly Message[],
): Message[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) {
    const had = byId.get(m.id);
    if (!had || progress(m) >= progress(had)) byId.set(m.id, m);
  }
  return [...byId.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

/** Pending messages the API has answered for are no longer pending. */
export const settlePending = (
  pending: readonly PendingMessage[],
  sentClientIds: ReadonlySet<string>,
): PendingMessage[] => pending.filter((p) => !sentClientIds.has(p.clientId));

/** The other member's newest message the caller has not read yet: what `POST /read` marks. */
export const newestUnreadFromOther = (
  messages: readonly Message[],
  me: string,
): Message | undefined =>
  messages.find((m) => m.senderId !== null && m.senderId !== me && m.readAt === null);

/** Why the caller cannot write yet, as the banner above the composer says it. */
export const blockerNotice = (blocker: MatchSummary['chatBlocker']): MessageKey | null => {
  switch (blocker) {
    case 'verification.required':
      return 'chat.blocker.verify';
    case 'verification.other_party_pending':
      return 'chat.blocker.otherPending';
    case 'match.closed':
      return 'chat.blocker.closed';
    default:
      return null;
  }
};

export type SendProblem =
  /** FR-CHAT-01: verify first (opens the verification screen). */
  | { kind: 'verify' }
  /** The match changed meanwhile (closed, the other member unverified, gone): reload it. */
  | { kind: 'reload'; message: MessageKey }
  /** Kept as failed with a reason; the member may edit or retry later. */
  | { kind: 'failed'; message: MessageKey };

/** What the screen does with a failed send (docs/05 §8.10 errors). */
export function sendProblem(status: number | 'network', body?: unknown): SendProblem {
  const code = (body as { code?: string } | null | undefined)?.code;
  if (code === 'verification.required') return { kind: 'verify' };
  if (code === 'verification.other_party_pending')
    return { kind: 'reload', message: 'chat.blocker.otherPending' };
  if (code === 'match.closed') return { kind: 'reload', message: 'chat.blocker.closed' };
  if (status === 404) return { kind: 'reload', message: 'chat.errors.gone' };
  if (code === 'message.new_conversation_limit')
    return { kind: 'failed', message: 'chat.errors.newChatLimit' };
  if (code === 'account.suspended') return { kind: 'failed', message: 'chat.errors.suspended' };
  if (code === 'validation.failed') return { kind: 'failed', message: 'chat.errors.invalid' };
  if (status === 429) return { kind: 'failed', message: 'chat.errors.tooFast' };
  if (status === 'network') return { kind: 'failed', message: 'chat.errors.network' };
  return { kind: 'failed', message: 'chat.errors.generic' };
}

/**
 * A chat photo processed in the background that did not become a message (docs/05 §8.9):
 * refused by the photo check, the chat closed meanwhile, not a usable photo, or no answer in time.
 */
export function queuedPhotoProblem(error: string | null | 'timeout'): SendProblem {
  if (error === 'explicit_content') return { kind: 'failed', message: 'chat.photo.refused' };
  if (error === 'not_allowed') return { kind: 'reload', message: 'chat.blocker.closed' };
  if (
    error === 'unsupported_format' ||
    error === 'not_an_image' ||
    error === 'animated' ||
    error === 'too_large'
  )
    return { kind: 'failed', message: 'chat.errors.invalid' };
  return { kind: 'failed', message: 'chat.errors.generic' };
}

/**
 * The Rishtas tab's two groups (docs/06 §8.9): new Rishtas nobody has written in yet (avatars),
 * and chats with messages, newest first (the API's order).
 */
export function rishtaSections(matches: readonly MatchSummary[]): {
  fresh: MatchSummary[];
  chats: MatchSummary[];
} {
  return {
    fresh: matches.filter((m) => m.lastMessage === null),
    chats: matches.filter((m) => m.lastMessage !== null),
  };
}

/** The list row's preview line: what the last message says, from whom. */
export function previewOf(
  m: MatchSummary,
  me: string,
): { key: MessageKey; params?: Record<string, string> } | { text: string; mine: boolean } {
  const last = m.lastMessage;
  if (!last) return { key: 'rishtas.sayHi', params: { name: m.other.displayName } };
  if (last.deleted) return { key: 'chat.deleted' };
  if (last.kind === 'image') return { key: 'chat.photo.preview' };
  if (last.kind !== 'text' || last.body === null) return { key: 'rishtas.update' };
  return { text: last.body, mine: last.senderId === me };
}

/** The chat stays fresh without Realtime by checking this often while it is open (ms). */
export const CHAT_POLL_MS = 5000;
/** The Rishtas list refreshes this often while it is shown (ms). */
export const LIST_POLL_MS = 15000;
export const MESSAGE_MAX_CHARS = 2000;
