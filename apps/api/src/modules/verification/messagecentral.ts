/**
 * DigiLocker identity verification through Message Central's eKYCNow (T16.2; FR-VER-01).
 *
 * Docs: https://www.messagecentral.com/product/ekyc-now/api/india (section "Individual identity:
 * Aadhaar via DigiLocker"). The flow, as documented there:
 *   1. POST {base}/aadhaar/digilocker-url   inputs purpose, company_name, redirection_url (+ user_flow)
 *      → a DigiLocker consent URL for the member.
 *   2. The member consents on DigiLocker's page and is sent back to `redirection_url`.
 *   3. GET {base}/aadhaar/url-status        input reference_id or digilocker_request_id
 *      → PENDING / AUTHENTICATED / EXPIRED / DENIED (poll until the member has consented).
 *   4. GET {base}/aadhaar/get-document      same input → name, DOB, gender, address, photo, XML.
 * Base URL https://ekyc.messagecentral.com/ekycbusiness/api/v1/. Every request sends the headers
 * `api_key: Bearer <key>` and `customer_id`; the page says an API's inputs are headers too unless
 * a table marks them as body fields (these four are not marked). There is no webhook and no
 * signature in the documented API, so the result is polled (`pollsResult`).
 *
 * Founder rule: DigiLocker only, never Aadhaar as a method. Only the consent flow above is used
 * (no Aadhaar number / OTP endpoint). From the document we keep name, date of birth and gender;
 * the address, photo and XML in the answer are dropped unread and never stored or logged.
 *
 * NOT CONFIRMED (the public page has no request/response examples for these four APIs; confirm
 * in the sandbox, console → Developers Guide → Sandbox): the exact response field names (parsed
 * tolerantly by `find()` below, in ONE place each), whether the consent URL arrives under
 * `consent_url`/`url`, and whether a stable DigiLocker user id is returned. Without one, the
 * identity key is a fingerprint of name, date of birth and gender (see `identityKey`, the one place to swap once a stable id is confirmed).
 */
import { createHash } from 'node:crypto';
import type { VerifiedGender } from '@flatrimony/shared';
import { isCalendarDate, looksLikeAadhaar } from './outcome.js';
import {
  DigiLockerUnavailable,
  type DigiLockerIdentity,
  type DigiLockerProvider,
  type ProviderResult,
} from './provider.js';

export const MESSAGE_CENTRAL_EKYC_URL = 'https://ekyc.messagecentral.com/ekycbusiness/api/v1';

export interface MessageCentralDigiLockerOptions {
  /** eKYC console → Developers Guide → API Key (without the "Bearer " prefix). */
  apiKey: string;
  /** eKYC console → Settings → Customer ID. */
  customerId: string;
  /** Where DigiLocker sends the member afterwards: a public API page (GET /digilocker/return). */
  redirectionUrl: string;
  baseUrl?: string;
  /** Shown on the consent page. */
  companyName?: string;
  /** A consent URL's lifetime when the answer names none. */
  ttlMs?: number;
  /** Fewest ms between two status calls for one session (the app polls every 2 s). */
  minPollMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** A provider reference holds no digits (the database refuses 12-digit runs in provider_ref). */
const encodeRef = (kind: 'r' | 'd', id: string) =>
  'mc_' +
  Buffer.from(`${kind}:${id}`, 'utf8')
    .toString('hex')
    .replace(/\d/g, (d) => String.fromCharCode(103 + Number(d))); // 0-9 → g-p; hex never uses g-p
function decodeRef(ref: string): { kind: 'r' | 'd'; id: string } | null {
  if (!/^mc_[a-p]+$/.test(ref)) return null;
  const hex = ref.slice(3).replace(/[g-p]/g, (c) => String(c.charCodeAt(0) - 103));
  if (hex.length % 2 !== 0) return null;
  const text = Buffer.from(hex, 'hex').toString('utf8');
  const m = /^([rd]):(.+)$/.exec(text);
  return m ? { kind: m[1] as 'r' | 'd', id: m[2]! } : null;
}

/** The first string or number under any of `names` (nested objects too, a few levels deep). */
function find(value: unknown, names: readonly string[], depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 4) return undefined;
  const obj = value as Record<string, unknown>;
  for (const n of names) {
    const v = obj[n];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  for (const v of Object.values(obj)) {
    const found = find(v, names, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD → YYYY-MM-DD, or null. */
export function normaliseDob(raw: string): string | null {
  const s = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const dmy = /^(\d{2})[-/.](\d{2})[-/.](\d{4})$/.exec(s);
  const out = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : null;
  return out && isCalendarDate(out) ? out : null;
}

function normaliseGender(raw: string): VerifiedGender | null {
  const g = raw.trim().toLowerCase();
  if (g === 'm' || g === 'male') return 'male';
  if (g === 'f' || g === 'female') return 'female';
  if (g === 't' || g === 'transgender' || g === 'other') return 'transgender';
  return null;
}

/**
 * The stable key the one-account rule and bans hash. A DigiLocker user id when the answer has one;
 * otherwise a fingerprint of name, date of birth and gender (never an Aadhaar or document number).
 */
function identityKey(doc: unknown, name: string, dob: string, gender: string): string | null {
  const id = find(doc, ['digilocker_id', 'digilockerId', 'digilocker_user_id']);
  if (id) {
    // Never Aadhaar-shaped or a bare number: a prefix must not get one past the repository's guard.
    if (looksLikeAadhaar(id) || /^\d{10,}$/.test(id) || !/^[A-Za-z0-9-]{4,64}$/.test(id))
      return null;
    return `dl-${id}`;
  }
  // Every script's letters and marks, so a Devanagari name keeps its identity.
  const words = name
    .normalize('NFKC')
    .toLocaleLowerCase('en-IN')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (!/\p{L}/u.test(words)) return null;
  const fingerprint = createHash('sha256').update(`${words}|${dob}|${gender}`).digest('hex');
  return `mcfp-${fingerprint.slice(0, 40)}`;
}

/** The consent page and the one result per session, with Message Central's calls behind them. */
export function messageCentralDigiLockerProvider(
  opts: MessageCentralDigiLockerOptions,
): DigiLockerProvider {
  const base = (opts.baseUrl ?? MESSAGE_CENTRAL_EKYC_URL).replace(/\/+$/, '');
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? 10 * 60_000;
  const minPollMs = opts.minPollMs ?? 3_000;
  const auth = { api_key: `Bearer ${opts.apiKey}`, customer_id: opts.customerId };
  /** Last answer per session, so the app's 2 s polling makes at most one status call per 3 s. */
  const recent = new Map<string, { at: number; result: ProviderResult }>();
  /** One get-document call at a time per session (it may be billed). */
  const inflight = new Map<string, Promise<ProviderResult>>();
  /** Consecutive unknown status answers per session. */
  const unknown = new Map<string, number>();
  /** Recent failures to reach the vendor, so an outage is not hit on every poll. */
  const recentErrors = new Map<string, { at: number; error: DigiLockerUnavailable }>();

  const call = async (method: 'GET' | 'POST', path: string, headers: Record<string, string>) => {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: { ...auth, ...headers, accept: 'application/json' },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
      });
    } catch (err) {
      throw new DigiLockerUnavailable(`message central unreachable: ${(err as Error).name}`);
    }
    // 4xx other than 429 with our own headers is a configuration problem, but is still "not
    // available" to the member; the status alone is logged (never the body).
    if (!res.ok) throw new DigiLockerUnavailable(`message central answered ${res.status}`);
    const body: unknown = await res.json().catch(() => undefined);
    if (body === undefined) throw new DigiLockerUnavailable('message central answered no JSON');
    return body;
  };

  const fetchResult = async (ref: { kind: 'r' | 'd'; id: string }): Promise<ProviderResult> => {
    const input = { [ref.kind === 'r' ? 'reference_id' : 'digilocker_request_id']: ref.id };
    const status = await call('GET', '/aadhaar/url-status', input);
    const state = (find(status, ['status', 'url_status', 'digilocker_status']) ?? '').toUpperCase();
    if (state === 'PENDING' || state === 'EXPIRED') return { state: 'pending' }; // expiry: ours
    if (state === 'DENIED') return { state: 'failed', reason: 'user_cancelled' };
    if (state !== 'AUTHENTICATED') {
      // Only the status name is logged (letters, bounded). Repeated, the attempt ends.
      const label = state.replace(/[^A-Z_]/g, '').slice(0, 24) || 'EMPTY';
      unknown.set(ref.id, (unknown.get(ref.id) ?? 0) + 1);
      if ((unknown.get(ref.id) ?? 0) >= 3) return { state: 'failed', reason: 'provider_error' };
      throw new DigiLockerUnavailable(`message central answered unknown status ${label}`);
    }
    unknown.delete(ref.id);

    const doc = await call('GET', '/aadhaar/get-document', input);
    const name = find(doc, ['name', 'full_name']);
    const dobRaw = find(doc, ['dob', 'date_of_birth', 'birth_date']);
    const genderRaw = find(doc, ['gender']);
    const dateOfBirth = dobRaw ? normaliseDob(dobRaw) : null;
    const gender = genderRaw ? normaliseGender(genderRaw) : null;
    // The member consented but the answer is unusable: a failed attempt they can retry, not a
    // server error that the app would wait on.
    if (!name || name.length > 120 || !dateOfBirth || !gender)
      return { state: 'failed', reason: 'provider_error' };
    const digilockerId = identityKey(doc, name, dateOfBirth, gender);
    if (!digilockerId) return { state: 'failed', reason: 'provider_error' };
    const identity: DigiLockerIdentity = { name, dateOfBirth, gender, digilockerId };
    return { state: 'consented', identity };
  };

  return {
    name: 'messagecentral',
    pollsResult: true,
    async start() {
      const body = await call('POST', '/aadhaar/digilocker-url', {
        purpose: 'Identity verification on Flatrimony',
        company_name: opts.companyName ?? 'Flatrimony',
        redirection_url: opts.redirectionUrl,
      });
      const url = find(body, ['consent_url', 'digilocker_url', 'url', 'redirect_url']);
      const referenceId = find(body, ['reference_id']);
      const requestId = find(body, ['digilocker_request_id']);
      let valid: boolean;
      try {
        valid = !!url && new URL(url).protocol === 'https:';
      } catch {
        valid = false;
      }
      const id = referenceId ?? requestId;
      if (!valid || !id) throw new DigiLockerUnavailable('message central answered no session');
      return {
        providerRef: encodeRef(referenceId ? 'r' : 'd', id),
        redirectUrl: url!,
        expiresAt: new Date(now() + ttlMs),
      };
    },
    async result(providerRef) {
      const ref = decodeRef(providerRef);
      if (!ref) return null;
      const t = now();
      for (const [k, v] of recent) if (t - v.at > 60_000) recent.delete(k);
      for (const [k, v] of recentErrors) if (t - v.at > 60_000) recentErrors.delete(k);
      const cached = recent.get(providerRef);
      if (cached && t - cached.at < minPollMs) return cached.result;
      const failed = recentErrors.get(providerRef);
      if (failed && t - failed.at < minPollMs) throw failed.error;
      let run = inflight.get(providerRef);
      if (!run) {
        run = fetchResult(ref)
          .then((result) => {
            recent.set(providerRef, { at: now(), result });
            return result;
          })
          .catch((err: unknown) => {
            if (err instanceof DigiLockerUnavailable)
              recentErrors.set(providerRef, { at: now(), error: err });
            throw err;
          })
          .finally(() => inflight.delete(providerRef));
        inflight.set(providerRef, run);
      }
      return run;
    },
  };
}
