/**
 * Push delivery through Expo Push (docs/05 §10; ADR stack: Expo). The mock is the default until the
 * Expo account and EAS project exist (T1.12, Blocked): without them the app gets no push token, so
 * there is nothing real to send to. Never log a push token or a notification's text.
 */

export interface PushMessage {
  to: string;
  title: string;
  data: Record<string, unknown>;
  channelId: string;
  priority: 'high' | 'normal';
}

/** Per message, in order: delivered to Expo, the token is dead (forget it), or failed (retry). */
export type PushOutcome = 'ok' | 'unregistered' | 'error';

export interface PushSender {
  readonly name: string;
  send(messages: PushMessage[], signal?: AbortSignal): Promise<PushOutcome[]>;
}

export function mockPushSender(): PushSender & { readonly sent: PushMessage[] } {
  const sent: PushMessage[] = [];
  return {
    name: 'mock',
    sent,
    async send(messages, signal) {
      signal?.throwIfAborted();
      sent.push(...messages);
      return messages.map(() => 'ok');
    },
  };
}

const EXPO_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo takes at most 100 messages a request. */
export const EXPO_BATCH = 100;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Expo's push API (tickets only; receipts are a later refinement). */
export function expoPushSender(
  opts: { accessToken?: string; fetchImpl?: FetchLike } = {},
): PushSender {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    name: 'expo',
    async send(messages, signal) {
      const out: PushOutcome[] = [];
      for (let i = 0; i < messages.length; i += EXPO_BATCH) {
        const batch = messages.slice(i, i + EXPO_BATCH);
        try {
          const res = await fetchImpl(EXPO_URL, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              ...(opts.accessToken ? { authorization: `Bearer ${opts.accessToken}` } : {}),
            },
            body: JSON.stringify(batch.map((m) => ({ ...m, sound: 'default' }))),
            ...(signal ? { signal } : {}),
          });
          const body = (await res.json().catch(() => null)) as {
            data?: { status?: string; details?: { error?: string } }[];
          } | null;
          for (let j = 0; j < batch.length; j += 1) {
            const ticket = res.ok ? body?.data?.[j] : undefined;
            out.push(
              ticket?.status === 'ok'
                ? 'ok'
                : ticket?.details?.error === 'DeviceNotRegistered'
                  ? 'unregistered'
                  : 'error',
            );
          }
        } catch {
          for (let j = 0; j < batch.length; j += 1) out.push('error');
        }
      }
      return out;
    },
  };
}
