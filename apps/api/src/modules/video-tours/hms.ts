/**
 * 100ms (https://www.100ms.live) as the live video tour provider (FR-SAFE-06, T16.4).
 *
 * No native SDK: each tour gets its own 100ms room (REST management API) and one room code for
 * the members' role; a member's join link is the 100ms Prebuilt page
 * `https://<subdomain>.app.100ms.live/meeting/<room-code>`, which opens in the browser (Android
 * and the website). The link holds only a room code, nothing about the member.
 *
 * Docs used:
 *  - management token (HS256 JWT: access_key, type "management", version 2, jti, iat, nbf, exp):
 *    https://www.100ms.live/docs/concepts/v2/concepts/security-and-tokens
 *  - create a room, POST /v2/rooms:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/Rooms/create-via-api
 *  - room code for one role, POST /v2/room-codes/room/{room_id}/role/{role}:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/room-codes/create-room-code-api
 *  - end the session, POST /v2/active-rooms/{room_id}/end-room (`lock: true` bars rejoining):
 *    https://www.100ms.live/docs/server-side/v2/active-rooms/end-active-room
 *  - disable a room, POST /v2/rooms/{room_id} `{ enabled: false }`:
 *    https://www.100ms.live/docs/server-side/v2/api-reference/Rooms/disable-or-enable
 *
 * Nothing is recorded: every room is created with `recording_info.enabled = false`, and the
 * template must have no recording either (docs/03). Nothing of a call, a code or a token is logged.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { ApiError } from '../../plugins/errors.js';
import type { VideoProvider } from './routes.js';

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

/** The settings from the environment (env.ts already checked they are all there). */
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

/** Room refs are stored as `<room id>~<room code>`, cut into short pieces: the database refuses
 * ten digits in a row in a room ref (phone numbers), and ids are mostly digits and a-f. */
const CHUNK = 6;
export function encodeRef(roomId: string, code: string): string {
  const cut = (s: string) => s.match(new RegExp(`.{1,${CHUNK}}`, 'g'))!.join('.');
  return `${cut(roomId)}~${cut(code)}`;
}
export function decodeRef(ref: string): { roomId: string; code: string } | null {
  const [id, code, ...rest] = ref.split('~');
  if (!id || !code || rest.length) return null;
  return { roomId: id.replace(/\./g, ''), code: code.replace(/\./g, '') };
}

export function hmsVideoProvider(cfg: HmsConfig): VideoProvider {
  const doFetch = cfg.fetch ?? fetch;
  const timeoutMs = cfg.timeoutMs ?? 8000;
  const now = cfg.now ?? Date.now;
  const role = cfg.role ?? 'guest';
  const subdomain = cfg.subdomain.replace(/\.app\.100ms\.live.*$/, '').replace(/[^a-z0-9-]/gi, '');

  const managementToken = (): string => {
    const iat = Math.floor(now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64url(
      JSON.stringify({
        access_key: cfg.accessKey,
        type: 'management',
        version: 2,
        jti: randomUUID(),
        iat,
        nbf: iat,
        exp: iat + 5 * 60,
      }),
    );
    const sig = createHmac('sha256', cfg.appSecret).update(`${head}.${body}`).digest('base64url');
    return `${head}.${body}.${sig}`;
  };

  const unavailable = () =>
    new ApiError('upstream.unavailable', { title: 'Video tours are not available right now' });

  /** One call; null on a non-2xx answer when `lenient`, else the vendor's failure is a 503. */
  async function call<T>(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    lenient = false,
  ): Promise<T | null> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${API}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${managementToken()}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (lenient) return null;
      // Only the error's name: never the message (it can hold a URL).
      throw Object.assign(unavailable(), { cause: (err as Error).name });
    }
    if (!res.ok) {
      if (lenient) return null;
      throw Object.assign(unavailable(), { cause: `hms_${res.status}` });
    }
    try {
      return (await res.json()) as T;
    } catch {
      if (lenient) return null;
      throw Object.assign(unavailable(), { cause: 'hms_bad_json' });
    }
  }

  return {
    name: 'hms',
    async createRoom(minutes, signal?: AbortSignal) {
      const room = await call<{ id?: string }>(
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
      if (!room?.id) throw Object.assign(unavailable(), { cause: 'hms_bad_room' });
      let code: { code?: string } | null;
      try {
        code = await call<{ code?: string }>(
          `/room-codes/room/${encodeURIComponent(room.id)}/role/${encodeURIComponent(role)}`,
          undefined,
          signal,
        );
        if (!code?.code) throw Object.assign(unavailable(), { cause: 'hms_bad_code' });
      } catch (err) {
        // No code, no use for the room: do not leave it open.
        await closeIds(room.id);
        throw err;
      }
      return { roomRef: encodeRef(room.id, code.code) };
    },
    async joinUrl(roomRef) {
      const ref = decodeRef(roomRef);
      if (!ref) throw unavailable();
      return `https://${subdomain}.app.100ms.live/meeting/${encodeURIComponent(ref.code)}`;
    },
    async closeRoom(roomRef) {
      const ref = decodeRef(roomRef);
      if (ref) await closeIds(ref.roomId);
    },
  };

  /** Ends the live session (nobody can rejoin) and disables the room (and so its codes). */
  async function closeIds(roomId: string): Promise<void> {
    const id = encodeURIComponent(roomId);
    // No live session is a normal answer here: ignore it.
    await call(
      `/active-rooms/${id}/end-room`,
      { reason: 'tour ended', lock: true },
      undefined,
      true,
    );
    await call(`/rooms/${id}`, { enabled: false }, undefined, true);
  }
}
