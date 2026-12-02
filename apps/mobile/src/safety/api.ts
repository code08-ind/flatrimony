/**
 * The safety calls (docs/05 §8.12): trusted contacts, safety sessions, location batches and SOS.
 * Each answers with parsed data or why not; the numbers typed here go in the body only.
 */
import { randomUUID } from 'expo-crypto';
import { safetyProblem } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  CurrentSafetySession,
  SafetySession,
  SosResponse,
  TrustedContact,
  TrustedContactList,
  type SafetyPoint,
} from '@flatrimony/shared';
import { api, NetworkError } from '../api';

type Locale = 'en' | 'hi';
type Result<T> =
  { ok: true; data: T } | { ok: false; problem: MessageKey; status: number | 'network' };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } } | null,
): Promise<Result<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      if (!schema) return { ok: true, data: undefined as T };
      const parsed = schema.safeParse(res.body);
      if (parsed.success) return { ok: true, data: parsed.data };
    }
    return { ok: false, problem: safetyProblem(res.status, res.body), status: res.status };
  } catch (err) {
    if (err instanceof NetworkError)
      return { ok: false, problem: safetyProblem('network'), status: 'network' };
    throw err;
  }
}

export const fetchContacts = () => call('/me/trusted-contacts', {}, TrustedContactList);

export const addContact = (name: string, phone: string) =>
  call('/me/trusted-contacts', { method: 'POST', body: { name, phone } }, TrustedContact);

export const removeContact = (contactId: string) =>
  call<void>(`/me/trusted-contacts/${contactId}`, { method: 'DELETE' }, null);

export const fetchCurrent = () => call('/safety/sessions/current', {}, CurrentSafetySession);

/** Starts sharing for a visit (texts the contacts their link), in the member's language. */
export const startSharing = (locale: Locale, meetupId?: string) =>
  call(
    '/safety/sessions',
    { method: 'POST', locale, body: { type: 'visit', ...(meetupId ? { meetupId } : {}) } },
    SafetySession,
  );

export const sendPoints = (sessionId: string, points: SafetyPoint[]) =>
  call<{ accepted: number }>(
    `/safety/sessions/${sessionId}/locations`,
    { method: 'POST', body: { points } },
    { safeParse: (v) => ({ success: true, data: v as { accepted: number } }) },
  );

export const endSharing = (sessionId: string) =>
  call(`/safety/sessions/${sessionId}/end`, { method: 'POST' }, SafetySession);

/** SOS. A retry with the same key never texts twice. */
export const sendSos = (
  locale: Locale,
  key: string,
  body: { location?: { lat: number; lng: number; accuracyM?: number }; meetupId?: string },
) => call('/safety/sos', { method: 'POST', locale, body, idempotencyKey: key }, SosResponse);

export const newSosKey = () => randomUUID();
