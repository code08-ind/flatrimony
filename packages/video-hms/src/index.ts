/**
 * 100ms (https://www.100ms.live) as the live video tour provider (FR-SAFE-06, T16.4), shared by
 * the API (rooms, join links, closing on end) and the worker (closing rooms of tours that expired).
 *
 * No native SDK: each tour gets its own 100ms room (REST management API). Nobody joins with a room
 * code (the shared code of a role would let a forwarded link in): each member's link carries their
 * own short-lived auth token, `https://<subdomain>.app.100ms.live/preview/<room-id>/<role>?auth_token=…`.
 * The token holds the room, the role and an opaque user id (an HMAC of the member's id, no
 * personal data). No room code is ever created, so there is no shared way in.
 *
 * Docs used:
 *  - management token and auth token (HS256 JWTs; claims access_key, type "management" | "app",
 *    version 2, jti, iat, nbf, exp; the auth token adds room_id, user_id, role):
 *    https://www.100ms.live/docs/concepts/v2/concepts/security-and-tokens
 *  - create a room, POST /v2/rooms:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/Rooms/create-via-api
 *  - end the session, POST /v2/active-rooms/{room_id}/end-room (`lock: true` bars rejoining):
 *    https://www.100ms.live/docs/server-side/v2/active-rooms/end-active-room
 *  - disable a room, POST /v2/rooms/{room_id} `{ enabled: false }`:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/Rooms/disable-or-enable
 *  - Prebuilt URL `/preview/<room_id>/<role>` with the `auth_token` query parameter:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/external-streams/start-external-stream-for-room
 *
 * Nothing is recorded: every room is created with `recording_info.enabled = false`, and the
 * template must have no recording either (docs/03). Nothing of a call, a token or a member is
 * logged here; callers log only `HmsError.status`.
 */
import { createHmac, randomUUID } from 'node:crypto';

export interface HmsConfig {
  accessKey: string;
  appSecret: string;
  templateId: string;
  /** The Prebuilt subdomain: `<subdomain>.app.100ms.live`. */
  subdomain: string;
  /** The template role both members join as (default `guest`). */
  role?: string;
  fetch?: typeof fetch;
  /** Request timeout in ms (default 8000). */
  timeoutMs?: number;
  now?: () => number;
}

/** The vendor failed: `status` is its HTTP status, or 0 for a timeout, network or format failure. */
export class HmsError extends Error {
  constructor(readonly status: number) {
    super(`100ms request failed (${status})`);
    this.name = 'HmsError';
  }
}

export interface HmsProvider {
  readonly name: 'hms';
  createRoom(minutes: number, signal?: AbortSignal): Promise<{ roomRef: string }>;
  joinUrl(roomRef: string, userId: string): Promise<string>;
  /**
   * Ends the live session (nobody can rejoin) and disables the room. "No live session" is fine;
   * any other failure throws `HmsError` and the room stays open for a retry.
   */
  closeRoom(roomRef: string, signal?: AbortSignal): Promise<void>;
}

/** The settings from the environment (the API's env.ts already checked they are all there). */
export function hmsConfig(env: {
  HMS_ACCESS_KEY?: string | undefined;
  HMS_APP_SECRET?: string | undefined;
  HMS_TEMPLATE_ID?: string | undefined;
  HMS_SUBDOMAIN?: string | undefined;
  HMS_ROLE?: string | undefined;
}): HmsConfig {
  if (!env.HMS_ACCESS_KEY || !env.HMS_APP_SECRET || !env.HMS_TEMPLATE_ID || !env.HMS_SUBDOMAIN)
    throw new Error('VIDEO_PROVIDER=hms needs the HMS_* settings');
  return {
    accessKey: env.HMS_ACCESS_KEY,
    appSecret: env.HMS_APP_SECRET,
    templateId: env.HMS_TEMPLATE_ID,
    subdomain: env.HMS_SUBDOMAIN,
    ...(env.HMS_ROLE ? { role: env.HMS_ROLE } : {}),
  };
}

const API = 'https://api.100ms.live/v2';
const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/**
 * Room refs are stored as the room id cut into short pieces: the database refuses ten digits in a
 * row in a room ref (phone numbers), and room ids are mostly digits.
 */
const CHUNK = 6;
export function encodeRef(roomId: string): string {
  return roomId.match(new RegExp(`.{1,${CHUNK}}`, 'g'))?.join('.') ?? '';
}
export function decodeRef(ref: string): string | null {
  const id = ref.replace(/\./g, '');
  return /^[A-Za-z0-9]{8,64}$/.test(id) ? id : null;
}

/** An auth token lasts as long as a tour can (a little more), then it is useless. */
const AUTH_TOKEN_SECONDS = 35 * 60;

export function hmsProvider(cfg: HmsConfig): HmsProvider {
  const doFetch = cfg.fetch ?? fetch;
  const timeoutMs = cfg.timeoutMs ?? 8000;
  const now = cfg.now ?? Date.now;
  const role = cfg.role ?? 'guest';
  const subdomain = cfg.subdomain.replace(/\.app\.100ms\.live.*$/, '').replace(/[^a-z0-9-]/gi, '');

  const sign = (claims: Record<string, unknown>, seconds: number): string => {
    const iat = Math.floor(now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64url(
      JSON.stringify({
        access_key: cfg.accessKey,
        ...claims,
        version: 2,
        jti: randomUUID(),
        iat,
        nbf: iat,
        exp: iat + seconds,
      }),
    );
    const sig = createHmac('sha256', cfg.appSecret).update(`${head}.${body}`).digest('base64url');
    return `${head}.${body}.${sig}`;
  };

  /** One POST; returns the status and the parsed body (null when none or not JSON). */
  async function post(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<{ status: number; json: unknown }> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${API}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${sign({ type: 'management' }, 5 * 60)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new HmsError(0); // a timeout, an abort or the network: never the message (a URL)
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, json: null };
    }
    try {
      return { status: res.status, json: await res.json() };
    } catch {
      return { status: res.status, json: null };
    }
  }

  return {
    name: 'hms',
    async createRoom(minutes, signal) {
      const { status, json } = await post(
        '/rooms',
        {
          name: `tour-${randomUUID()}`,
          description: 'Flatrimony video tour',
          template_id: cfg.templateId,
          recording_info: { enabled: false },
          max_duration_seconds: Math.max(120, Math.round(minutes * 60)),
        },
        signal,
      );
      const id = (json as { id?: unknown } | null)?.id;
      if (status < 200 || status >= 300 || typeof id !== 'string' || !decodeRef(id))
        throw new HmsError(status < 200 || status >= 300 ? status : 0);
      return { roomRef: encodeRef(id) };
    },
    async joinUrl(roomRef, userId) {
      const roomId = decodeRef(roomRef);
      if (!roomId) throw new HmsError(0);
      const opaque = createHmac('sha256', cfg.appSecret)
        .update(`user:${userId}`)
        .digest('hex')
        .slice(0, 32);
      const token = sign(
        { type: 'app', room_id: roomId, user_id: opaque, role },
        AUTH_TOKEN_SECONDS,
      );
      return `https://${subdomain}.app.100ms.live/preview/${encodeURIComponent(roomId)}/${encodeURIComponent(role)}?auth_token=${token}`;
    },
    async closeRoom(roomRef, signal) {
      const roomId = decodeRef(roomRef);
      if (!roomId) return; // nothing of ours
      const id = encodeURIComponent(roomId);
      const end = await post(
        `/active-rooms/${id}/end-room`,
        { reason: 'tour ended', lock: true },
        signal,
      );
      // 400/404: there is no live session (nobody joined, or it already ended): fine.
      if (!(end.status >= 200 && end.status < 300) && end.status !== 400 && end.status !== 404)
        throw new HmsError(end.status);
      const off = await post(`/rooms/${id}`, { enabled: false }, signal);
      if (off.status < 200 || off.status >= 300) throw new HmsError(off.status);
    },
  };
}
