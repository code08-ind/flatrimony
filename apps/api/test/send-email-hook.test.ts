/**
 * Supabase Auth's Send Email hook: signed requests only, codes only (never a link), each code to
 * the address it belongs to, our limits and bans enforced, nothing personal in the logs.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { OTP_LIMITS } from '@flatrimony/shared';
import { mockEmailProvider, type EmailProvider } from '@flatrimony/texting';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { createIdentifierHasher } from '../src/lib/hashing.js';
import { signWebhook } from '../src/lib/standard-webhooks.js';
import { memoryBansRepository, type BansRepository } from '../src/modules/auth/bans.js';

const PEPPER = randomBytes(32).toString('base64');
const hash = createIdentifierHasher(PEPPER);
const secretB64 = randomBytes(32).toString('base64');
const KEY = Buffer.from(secretB64, 'base64');
const NOW = 1_800_000_000_000;

let open: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(open.map((a) => a.close()));
  open = [];
});

async function setup(
  opts: { banned?: string[]; bans?: BansRepository; provider?: EmailProvider } = {},
) {
  const mail = mockEmailProvider({ now: () => NOW });
  const logs: string[] = [];
  const app = await buildApp({
    env: loadEnv({
      NODE_ENV: 'test',
      HASH_PEPPER: PEPPER,
      SEND_EMAIL_HOOK_SECRETS: `v1,whsec_${secretB64}`,
    }),
    now: () => NOW,
    emailProvider: opts.provider ?? mail,
    bansRepo:
      opts.bans ??
      memoryBansRepository({ email: (opts.banned ?? []).map((a) => hash('account_email', a)) }),
    logStream: { write: (line) => void logs.push(line) },
  });
  open.push(app);
  const deliver = (
    payload: unknown,
    o: { id?: string; key?: Buffer; at?: number; type?: string } = {},
  ) => {
    const id = o.id ?? `msg_${randomUUID()}`;
    const ts = Math.floor((o.at ?? NOW) / 1000);
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return app.inject({
      method: 'POST',
      url: '/webhooks/auth/send-email',
      headers: {
        'content-type': o.type ?? 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(ts),
        'webhook-signature': `v1,${signWebhook(o.key ?? KEY, id, ts, body)}`,
      },
      payload: body,
    });
  };
  return { app, mail, logs, deliver };
}

/** As Auth sends it: unused fields are empty strings. */
const signIn = (email: string, code = '123456', extra: object = {}) => ({
  user: { id: randomUUID(), email, phone: '', ...extra },
  email_data: {
    token: code,
    token_hash: 'abcdefabcdefabcdef',
    redirect_to: 'https://evil.example',
    email_action_type: 'magiclink',
    site_url: 'http://127.0.0.1:3000',
    token_new: '',
    token_hash_new: '',
  },
});

describe('Send Email hook', () => {
  it('sends the code, in the member’s language, and never a link', async () => {
    const { mail, deliver } = await setup();
    const res = await deliver(signIn('asha@example.com', '012345'));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({});
    const sent = mail.latest('asha@example.com', NOW)!;
    expect(sent.subject).toBe('012345 is your Flatrimony code');
    expect(sent.text).toContain('012345');
    expect(sent.html).toContain('012345');
    expect(`${sent.text}${sent.html}`).not.toMatch(/https?:|abcdef/);

    await deliver(signIn('ravi@example.com', '999111', { user_metadata: { language: 'hi' } }));
    expect(mail.latest('ravi@example.com', NOW)!.subject).toMatch(/\p{Script=Devanagari}/u);
  });

  it('a change of address: the old address gets `token`, the new one `token_new`', async () => {
    const { mail, deliver } = await setup();
    const change = (user: object, data: object) => ({
      user: { id: randomUUID(), ...user },
      email_data: { email_action_type: 'email_change', ...data },
    });
    const both = change(
      { email: 'old@example.com', new_email: 'new@example.com' },
      { token: '111111', token_new: '222222' },
    );
    expect((await deliver(both)).statusCode).toBe(200);
    expect(mail.latest('old@example.com', NOW)!.text).toContain('111111');
    expect(mail.latest('new@example.com', NOW)!.text).toContain('222222');

    // One pair only would mean Supabase stopped asking the old address: refused, not half-sent.
    const single = change(
      { email: 'old2@example.com', new_email: 'new2@example.com' },
      { token: '333333', token_new: '' },
    );
    expect((await deliver(single)).statusCode).toBe(400);
    expect(mail.latest('new2@example.com', NOW)).toBeUndefined();
  });

  it('refuses links, invitations and passwords; account news is quietly not sent', async () => {
    const { mail, deliver } = await setup();
    for (const type of ['recovery', 'invite', 'reauthentication']) {
      const p = signIn('asha@example.com');
      p.email_data.email_action_type = type;
      expect((await deliver(p)).statusCode, type).toBe(400);
    }
    const news = signIn('asha@example.com');
    news.email_data.email_action_type = 'email_changed_notification';
    expect((await deliver(news)).statusCode).toBe(200);
    expect(mail.sentCount).toBe(0);
  });

  it('refuses unsigned, stale, malformed and non-JSON requests', async () => {
    const { app, mail, deliver } = await setup();
    const ok = signIn('asha@example.com');
    expect((await deliver(ok, { key: randomBytes(32) })).statusCode).toBe(401);
    expect((await deliver(ok, { at: NOW - 10 * 60_000 })).statusCode).toBe(401);
    expect((await deliver('{')).statusCode).toBe(400);
    expect((await deliver(signIn('asha@example.com', '12345'))).statusCode).toBe(400);
    expect((await deliver(signIn('not-an-address'))).statusCode).toBe(400);
    expect((await deliver('x'.repeat(21 * 1024))).statusCode).toBe(413);
    expect((await deliver('a=b', { type: 'text/plain' })).statusCode).toBeGreaterThanOrEqual(400);
    const bare = await app.inject({
      method: 'POST',
      url: '/webhooks/auth/send-email',
      payload: {},
    });
    expect(bare.statusCode).toBe(401);
    expect(bare.json()).toEqual({ error: { http_code: 401, message: expect.any(String) } });
    expect(mail.sentCount).toBe(0);
  });

  it('a banned and an over-limit address get the same answer, with no retry hint', async () => {
    const { mail, deliver } = await setup({ banned: ['broker@gmail.com'] });
    for (let i = 0; i < OTP_LIMITS.perAddress.max; i++)
      expect((await deliver(signIn('busy@example.com'))).statusCode).toBe(200);
    const busy = await deliver(signIn('busy+1@example.com'));
    const banned = await deliver(signIn('bro.ker+2@gmail.com'));
    expect([busy.statusCode, banned.statusCode]).toEqual([403, 403]);
    expect(banned.json()).toEqual(busy.json());
    expect(banned.headers['retry-after']).toBeUndefined();
    expect(mail.sentCount).toBe(OTP_LIMITS.perAddress.max);
  });

  it('a member cannot move to a banned address; neither address gets a code', async () => {
    const { mail, deliver } = await setup({ banned: ['broker@example.com'] });
    const res = await deliver({
      user: { id: randomUUID(), email: 'me@example.com', new_email: 'broker@example.com' },
      email_data: { email_action_type: 'email_change', token: '111111', token_new: '222222' },
    });
    expect(res.statusCode).toBe(403);
    expect(mail.sentCount).toBe(0);
  });

  it('a failed send asks Auth to retry and does not use up the limit', async () => {
    const { mail, deliver } = await setup();
    mail.failFor('asha@example.com', 6);
    for (let i = 0; i < 6; i++) {
      const res = await deliver(signIn('asha@example.com'), { id: 'msg_same' });
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBeTruthy();
    }
    expect((await deliver(signIn('asha@example.com'), { id: 'msg_same' })).statusCode).toBe(200);
    // The same delivery again is acknowledged and not sent twice.
    expect((await deliver(signIn('asha@example.com'), { id: 'msg_same' })).statusCode).toBe(200);
    expect(mail.sentCount).toBe(1);
  });

  it('fails closed when the ban check hangs', async () => {
    const { mail, deliver } = await setup({
      bans: { isBanned: () => new Promise(() => undefined) },
    });
    const res = await deliver(signIn('asha@example.com'));
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(mail.sentCount).toBe(0);
  });

  it('logs neither addresses nor codes', async () => {
    const { logs, mail, deliver } = await setup({ banned: ['broker@example.com'] });
    mail.failFor('down@example.com');
    for (const a of ['asha', 'broker', 'down']) await deliver(signIn(`${a}@example.com`, '864209'));
    const all = logs.join('\n');
    expect(all).toContain('otp.sent');
    for (const secret of ['example.com', '864209', secretB64]) expect(all).not.toContain(secret);
  });
});
