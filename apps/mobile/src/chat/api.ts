/**
 * The chat calls (docs/05 §8.9–8.10): the Rishtas list, one match, its messages, sending and read
 * receipts. Each answers with parsed data or why not; nothing here decides what the screen shows.
 */
import { randomUUID } from 'expo-crypto';
import {
  fetchWithTimeout,
  meetupProblem,
  pollUpload,
  queuedPhotoProblem,
  sendProblem,
  type SendProblem,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  DecisionState,
  MatchDetail,
  MatchPage,
  Meetup,
  MeetupList,
  QueuedPhotoStatus,
  Message,
  MessagePage,
  PhotoUploadUrlResponse,
  SharingState,
  type ProposeMeetupRequest,
} from '@flatrimony/shared';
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

/**
 * One send. A retry of the same message reuses its client id and key, so it lands once. A photo
 * is processed in the background (`Prefer: respond-async`, 202): the app waits for it, then reads
 * the message it became.
 */
export async function sendMessage(
  matchId: string,
  pending: { clientId: string; key: string; body: string; image?: { storageKey?: string } },
): Promise<SendResult> {
  try {
    const res = await api(`/matches/${matchId}/messages`, {
      method: 'POST',
      body: pending.image?.storageKey
        ? { clientId: pending.clientId, kind: 'image', storageKey: pending.image.storageKey }
        : { clientId: pending.clientId, kind: 'text', body: pending.body },
      idempotencyKey: pending.key,
      ...(pending.image ? { prefer: 'respond-async' as const } : {}),
    });
    if (res.status === 202) return await photoSent(matchId, res.body);
    const parsed = Message.safeParse(res.body);
    if ((res.status === 201 || res.status === 200) && parsed.success)
      return { ok: true, message: parsed.data };
    return { ok: false, problem: sendProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: sendProblem('network') };
    throw err;
  }
}

/** A queued chat photo: waits until it is the message (or why not), then reads that message. */
async function photoSent(matchId: string, queuedBody: unknown): Promise<SendResult> {
  const queued = QueuedPhotoStatus.safeParse(queuedBody);
  if (!queued.success) return { ok: false, problem: sendProblem(500) };
  const done = await pollUpload(async () => {
    const r = await api(`/matches/${matchId}/photo-uploads/${queued.data.id}`);
    const p = QueuedPhotoStatus.safeParse(r.body);
    return r.status === 200 && p.success ? p.data : null;
  });
  if (done === 'timeout') return { ok: false, problem: queuedPhotoProblem('timeout') };
  if (done.status !== 'done' || !done.resultId)
    return { ok: false, problem: queuedPhotoProblem(done.error) };
  const page = await fetchMessages(matchId);
  const message = page.ok ? page.data.data.find((m) => m.id === done.resultId) : undefined;
  return message ? { ok: true, message } : { ok: false, problem: sendProblem(500) };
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

/** Show one of the caller's live rooms in a person match (T5.4 follow-up). */
export async function shareRoom(
  matchId: string,
  listingId: string,
): Promise<{ ok: true; state: SharingState } | { ok: false; problem: SendProblem }> {
  try {
    const res = await api(`/matches/${matchId}/room-share`, {
      method: 'POST',
      body: { listingId },
    });
    const parsed = SharingState.safeParse(res.body);
    if ((res.status === 200 || res.status === 201) && parsed.success)
      return { ok: true, state: parsed.data };
    if (res.status === 409)
      return { ok: false, problem: { kind: 'failed', message: 'chat.share.room.failed' } };
    return { ok: false, problem: sendProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: sendProblem('network') };
    throw err;
  }
}

/** The match's meet-ups, newest first (FR-MEET-01). */
export const fetchMeetups = (matchId: string) => get(`/matches/${matchId}/meetups`, MeetupList);
/** The member's meet-ups still ahead across every Rishta, soonest first (the Rishtas tab). */
export const fetchUpcomingMeetups = () => get('/meetups/upcoming', MeetupList);

/** "Still interested?": open, and the caller's own answer (FR-MEET-03). */
export const fetchDecision = (matchId: string) =>
  get(`/matches/${matchId}/decision`, DecisionState);

type Write<T> = { ok: true; data: T } | { ok: false; problem: MessageKey };

async function write<T>(
  path: string,
  body: unknown,
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  idempotent = false,
): Promise<Write<T>> {
  try {
    const res = await api(path, {
      method: 'POST',
      ...(body !== undefined ? { body } : {}),
      ...(idempotent ? { idempotencyKey: randomUUID() } : {}),
    });
    const parsed = schema.safeParse(res.body);
    if ((res.status === 200 || res.status === 201) && parsed.success)
      return { ok: true, data: parsed.data };
    return { ok: false, problem: meetupProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: meetupProblem('network') };
    throw err;
  }
}

export const proposeMeetup = (matchId: string, body: ProposeMeetupRequest) =>
  write(`/matches/${matchId}/meetups`, body, Meetup);
export const respondMeetup = (meetupId: string, accept: boolean) =>
  write(`/meetups/${meetupId}/respond`, { response: accept ? 'accept' : 'decline' }, Meetup);
export const cancelMeetup = (meetupId: string) =>
  write(`/meetups/${meetupId}/cancel`, undefined, Meetup);
/** "I'm here" at the meet-up (FR-SAFE-05). */
export const checkInMeetup = (meetupId: string) =>
  write(`/meetups/${meetupId}/check-in`, undefined, Meetup);
export const sendDecision = (matchId: string, stillInterested: boolean) =>
  write(`/matches/${matchId}/decision`, { stillInterested }, DecisionState, true);

/** Uploading and the API's re-encoding take longer than an ordinary request on slow 4G. */
const PHOTO_TIMEOUT_MS = 60_000;

/**
 * FR-CHAT-02: uploads a photo already scaled down and saved as JPEG on the device to the signed
 * URL the API gives; answers the storage key to send. The API removes all metadata.
 */
export async function uploadChatPhoto(
  matchId: string,
  uri: string,
): Promise<{ ok: true; storageKey: string } | { ok: false; problem: SendProblem }> {
  try {
    const blob = await (await fetch(uri)).blob();
    const res = await api(`/matches/${matchId}/messages/image-upload-url`, {
      method: 'POST',
      body: { contentType: 'image/jpeg', sizeBytes: blob.size },
    });
    const parsed = PhotoUploadUrlResponse.safeParse(res.body);
    if (res.status !== 200 || !parsed.success)
      return { ok: false, problem: sendProblem(res.status, res.body) };
    const put = await fetchWithTimeout(
      parsed.data.uploadUrl,
      { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob },
      PHOTO_TIMEOUT_MS,
    );
    if (!put.ok)
      return {
        ok: false,
        problem: {
          kind: 'failed',
          message: put.status === 413 ? 'chat.photo.errors.tooLarge' : 'chat.photo.errors.failed',
        },
      };
    return { ok: true, storageKey: parsed.data.storageKey };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: sendProblem('network') };
    return { ok: false, problem: { kind: 'failed', message: 'chat.photo.errors.failed' } };
  }
}
