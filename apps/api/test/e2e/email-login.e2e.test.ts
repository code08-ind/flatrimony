/**
 * End-to-end email-code sign-in against a running local stack (FR-AUTH-01):
 *   client → Supabase Auth /otp → Send Email hook (this API, signed) → mock provider →
 *   dev outbox → Supabase Auth /verify → access token → this API's JWT verifier.
 * Plus the hardening: a code (or Google) is the ONLY way in; a new address needs both codes.
 *
 * Run with the full local stack and the API up:
 *   E2E_SUPABASE_URL=http://127.0.0.1:54321 E2E_SUPABASE_ANON_KEY=<anon key> \
 *   E2E_API_URL=http://127.0.0.1:8080 [E2E_DATABASE_URL=postgresql://…:54322/postgres] \
 *   [E2E_HASH_PEPPER=<HASH_PEPPER from apps/api/.env.local>] \
 *   pnpm --filter @flatrimony/api test:e2e
 * E2E_REVIEW_CODE=<the API's REVIEW_CODE> adds the Google Play reviewers' sign-in.
 * Skipped when the first three variables are not set.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createJwtVerifier } from '../../src/plugins/auth.js';
import { createIdentifierHasher } from '../../src/lib/hashing.js';

const SUPABASE = process.env.E2E_SUPABASE_URL;
const ANON = process.env.E2E_SUPABASE_ANON_KEY;
const API = process.env.E2E_API_URL;
const DB = process.env.E2E_DATABASE_URL;
/** The API's HASH_PEPPER (apps/api/.env.local), to plant a ban the API recognises. */
const PEPPER = process.env.E2E_HASH_PEPPER;
if (SUPABASE && !PEPPER)
  console.warn('E2E: E2E_HASH_PEPPER not set, skipping the banned-address test');

const created: string[] = [];
const address = () => {
  const a = `e2e-${randomBytes(6).toString('hex')}@example.test`;
  created.push(a);
  return a;
};

async function json(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

async function query<T>(text: string, values: unknown[]): Promise<T[]> {
  const client = new pg.Client({ connectionString: DB });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end();
  }
}

describe.skipIf(!SUPABASE || !ANON || !API)('email-code sign-in (local stack)', () => {
  const auth = (path: string, body: unknown, token?: string, method = 'POST') =>
    fetch(`${SUPABASE}/auth/v1/${path}`, {
      method,
      headers: {
        apikey: ANON!,
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const latest = async (email: string) => {
    const res = await fetch(`${API}/dev/email-outbox/latest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const body = await json(res);
    const text = typeof body.text === 'string' ? body.text : '';
    return {
      code: /^\d{6}$/m.exec(text)?.[0] ?? null,
      subject: body.subject as string | undefined,
      link: body.link as string | null | undefined,
    };
  };
  const verifier = createJwtVerifier({
    issuer: `${SUPABASE}/auth/v1`,
    jwksUrl: `${SUPABASE}/auth/v1/.well-known/jwks.json`,
  });

  async function signIn(email: string) {
    expect((await auth('otp', { email })).status).toBe(200);
    const { code } = await latest(email);
    expect(code).toMatch(/^\d{6}$/);
    const session = await json(await auth('verify', { type: 'email', email, token: code }));
    expect(typeof session.access_token).toBe('string');
    return { session, code: code! };
  }

  afterAll(async () => {
    if (DB && created.length > 0)
      await query('delete from auth.users where email = any($1)', [created]);
  });

  it('signs in; the API accepts the token; a code works once; refresh works', async () => {
    const email = address();
    expect((await auth('otp', { email, data: { language: 'hi' } })).status).toBe(200);
    const mail = await latest(email);
    // A code and never a link (a mail scanner opening a link would use it up).
    expect(mail.link).toBeNull();
    expect(mail.subject).toContain(mail.code!);
    expect(mail.subject).toMatch(/\p{Script=Devanagari}/u);

    const wrong = await auth('verify', {
      type: 'email',
      email,
      token: mail.code === '000000' ? '111111' : '000000',
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);

    const session = await json(await auth('verify', { type: 'email', email, token: mail.code }));
    const userId = (session.user as { id: string }).id;
    await expect(verifier(session.access_token as string)).resolves.toMatchObject({
      id: userId,
      appRole: 'user',
      otpAt: expect.any(Number),
    });
    expect(
      (await auth('verify', { type: 'email', email, token: mail.code })).status,
    ).toBeGreaterThanOrEqual(400);

    const refreshed = await json(
      await auth('token?grant_type=refresh_token', { refresh_token: session.refresh_token }),
    );
    await expect(verifier(refreshed.access_token as string)).resolves.toMatchObject({ id: userId });
  });

  it('waits 30 s before a second code while the first is unused', async () => {
    const email = address();
    expect((await auth('otp', { email })).status).toBe(200);
    expect((await auth('otp', { email })).status).toBe(429);
  });

  it('an existing member gets a code again, in the same account', async () => {
    const email = address();
    const first = await signIn(email);
    const again = await signIn(email.toUpperCase());
    expect((again.session.user as { id: string }).id).toBe(
      (first.session.user as { id: string }).id,
    );
  });

  it('refuses phone and anonymous sign-ups', async () => {
    expect((await auth('otp', { phone: '+919812345678' })).status).toBeGreaterThanOrEqual(400);
    expect((await auth('signup', {})).status).toBeGreaterThanOrEqual(400);
  });

  it('a password never signs in, set at sign-up or later', async () => {
    const email = address();
    const password = randomBytes(18).toString('base64url');
    const signup = await json(await auth('signup', { email, password }));
    expect(signup.access_token).toBeUndefined();
    const { code } = await latest(email);
    expect((await auth('verify', { type: 'email', email, token: code })).status).toBe(200);
    expect(
      (await auth('token?grant_type=password', { email, password })).status,
    ).toBeGreaterThanOrEqual(400);

    const other = address();
    const { session } = await signIn(other);
    await auth('user', { password }, session.access_token as string, 'PUT');
    expect(
      (await auth('token?grant_type=password', { email: other, password })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it('a new address needs the code sent to the old one AND the code sent to the new one', async () => {
    const email = address();
    const next = address();
    const { session, code: signInCode } = await signIn(email);
    const token = session.access_token as string;
    expect((await auth('user', { email: next }, token, 'PUT')).status).toBe(200);

    const [toOld, toNew] = [await latest(email), await latest(next)];
    expect(toOld.code).toMatch(/^\d{6}$/);
    expect(toOld.code).not.toBe(signInCode);
    expect(toNew.code).toMatch(/^\d{6}$/);

    const me = async () =>
      (
        await json(
          await fetch(`${SUPABASE}/auth/v1/user`, {
            headers: { apikey: ANON!, authorization: `Bearer ${token}` },
          }),
        )
      ).email;
    const one = await auth('verify', { type: 'email_change', email, token: toOld.code });
    expect(one.status).toBe(200);
    expect(await me()).toBe(email); // one code is not enough
    const two = await auth('verify', { type: 'email_change', email: next, token: toNew.code });
    expect(two.status).toBe(200);
    expect(await me()).toBe(next);
  });

  it('otp-guard allows a fresh address, then rate-limits it', async () => {
    const email = address();
    const deviceId = `e2e-${randomBytes(8).toString('hex')}`;
    const call = () =>
      fetch(`${API}/v1/auth/otp-guard`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, deviceId }),
      });
    for (let i = 0; i < 5; i++) expect((await call()).status).toBe(200);
    const blocked = await call();
    expect(blocked.status).toBe(429);
    expect((await json(blocked)).code).toBe('auth.otp_rate_limited');
  });

  it.skipIf(!DB || !PEPPER)(
    'a banned address gets no code even when the app skips otp-guard, nor with a +tag',
    async () => {
      const email = address();
      const hash = createIdentifierHasher(PEPPER!)('account_email', email);
      await query("insert into private.banned_identities (email_hash, reason) values ($1, 'e2e')", [
        hash,
      ]);
      try {
        const tagged = email.replace('@', '+again@');
        created.push(tagged);
        for (const e of [email, tagged]) {
          expect((await auth('otp', { email: e })).status).toBeGreaterThanOrEqual(400);
          expect((await latest(e)).code).toBeNull();
        }
      } finally {
        await query("delete from private.banned_identities where reason = 'e2e'", []);
      }
    },
  );

  const REVIEW_CODE = process.env.E2E_REVIEW_CODE;
  it.skipIf(!REVIEW_CODE || !DB)(
    'a review account signs in with the fixed code; others cannot',
    async () => {
      const reviewer = address();
      const member = address();
      const ids: string[] = [];
      for (const email of [reviewer, member]) {
        const { session } = await signIn(email);
        const id = (session.user as { id: string }).id;
        ids.push(id);
        await query(
          `insert into public.profiles (id, display_name, intent) values ($1, 'Play Reviewer', 'need_room')`,
          [id],
        );
      }
      await query('insert into private.review_accounts (user_id, created_by) values ($1, $1)', [
        ids[0],
      ]);
      const swap = (email: string, code: string) =>
        fetch(`${API}/v1/auth/review-code`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, code }),
        });
      expect((await swap(member, REVIEW_CODE!)).status).toBe(404);
      const res = await swap(reviewer, REVIEW_CODE!);
      expect(res.status).toBe(200);
      const { token } = (await res.json()) as { token: string };
      expect(token).not.toBe(REVIEW_CODE);
      const session = await json(await auth('verify', { type: 'email', email: reviewer, token }));
      await expect(verifier(session.access_token as string)).resolves.toMatchObject({ id: ids[0] });
    },
  );
});
