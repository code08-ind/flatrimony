/**
 * Authenticated calls to a Google API, shared by Play Billing (T16.8; the API buys, the worker syncs
 * refunds) and Play Integrity (T3.6).
 * Auth is a service account key JSON (the OAuth 2.0 JWT bearer flow,
 * https://developers.google.com/identity/protocols/oauth2/service-account) or, without a key, the
 * runtime's own service account from the metadata server (Cloud Run). Errors carry only a status or
 * an error name: never a URL, a body or a token.
 */
import { importPKCS8, SignJWT } from 'jose';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Cloud Run / GCE metadata server (Google Cloud docs: "Authenticate using the metadata server").
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-account/default/token';

export interface GoogleApiOptions {
  /** The OAuth scope of the API being called. */
  scope: string;
  /** The service account key JSON; unset: the runtime's service account. */
  serviceAccountJson?: string | undefined;
  /** The caller's "Google could not be reached or did not sign us in" error. */
  unavailable: (message: string) => Error;
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  now?: (() => number) | undefined;
}

/** Sends the request with a bearer token; the caller judges the answer's status. */
export type GoogleApiFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
  signal?: AbortSignal,
) => Promise<Response>;

export function googleApi(opts: GoogleApiOptions): GoogleApiFetch {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const timeout = (signal?: AbortSignal) => {
    const t = AbortSignal.timeout(opts.timeoutMs ?? 5_000);
    return signal ? AbortSignal.any([signal, t]) : t;
  };
  const key = opts.serviceAccountJson
    ? (JSON.parse(opts.serviceAccountJson) as { client_email: string; private_key: string })
    : null;
  let cached: { token: string; expiresAt: number } | null = null;

  const send = async (url: string, init: RequestInit, signal?: AbortSignal) => {
    try {
      return await doFetch(url, { ...init, signal: timeout(signal) });
    } catch (err) {
      throw opts.unavailable(`google unreachable: ${(err as Error).name}`);
    }
  };

  async function accessToken(signal?: AbortSignal): Promise<string> {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    let res: Response;
    if (key) {
      const iat = Math.floor(now() / 1000);
      const assertion = await new SignJWT({ scope: opts.scope })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(key.client_email)
        .setAudience(TOKEN_URL)
        .setIssuedAt(iat)
        .setExpirationTime(iat + 3600)
        .sign(await importPKCS8(key.private_key, 'RS256'));
      res = await send(
        TOKEN_URL,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        },
        signal,
      );
    } else {
      res = await send(
        `${METADATA_TOKEN_URL}?${new URLSearchParams({ scopes: opts.scope }).toString()}`,
        { headers: { 'Metadata-Flavor': 'Google' } },
        signal,
      );
    }
    if (!res.ok) throw opts.unavailable(`google auth answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (typeof body?.access_token !== 'string')
      throw opts.unavailable('google auth answered without a token');
    const ttl = typeof body.expires_in === 'number' ? body.expires_in : 300;
    cached = { token: body.access_token, expiresAt: now() + ttl * 1000 };
    return body.access_token;
  }

  return async (url, init = {}, signal) => {
    const authorization = `Bearer ${await accessToken(signal)}`;
    const res = await send(url, { ...init, headers: { ...init.headers, authorization } }, signal);
    if (res.status === 401) cached = null; // sign in again next time
    return res;
  };
}
