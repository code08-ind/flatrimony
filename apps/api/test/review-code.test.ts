/** The fixed code of Google Play's reviewers (T7.1): review accounts only, never an oracle. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { supabaseReviewSignIn, type ReviewSignIn } from '../src/modules/auth/review-code.js';

const CODE = '246810';
let open: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(open.map((a) => a.close()));
  open = [];
});

async function setup(env: Record<string, string> = { REVIEW_CODE: CODE }) {
  let clock = 1_800_000_000_000;
  const logs: string[] = [];
  const signIn = {
    account: vi.fn(async (email: string) =>
      email.toLowerCase() === 'play-a@example.com' ? 'play-a@example.com' : null,
    ),
    issue: vi.fn(async () => '555555'),
  } satisfies ReviewSignIn;
  const app = await buildApp({
    env: loadEnv({ NODE_ENV: 'test', ...env }),
    now: () => clock,
    reviewSignIn: signIn,
    logStream: { write: (line) => void logs.push(line) },
  });
  open.push(app);
  const ask = (email: string, code: string) =>
    app.inject({ method: 'POST', url: '/v1/auth/review-code', payload: { email, code } });
  return { ask, signIn, logs, later: (ms: number) => (clock += ms) };
}

describe('POST /v1/auth/review-code', () => {
  it('gives a review account a one-time code, and logs neither address nor code', async () => {
    const { ask, signIn, logs } = await setup();
    const res = await ask('Play-A@example.com', CODE);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ token: '555555' });
    expect(signIn.issue).toHaveBeenCalledWith('play-a@example.com');
    const text = logs.join('');
    for (const secret of ['play-a', CODE, '555555'])
      expect(text.toLowerCase()).not.toContain(secret);
  });

  it('answers a wrong code and a real member alike; a wrong code looks nobody up', async () => {
    const { ask, signIn } = await setup();
    const wrong = await ask('play-a@example.com', '111111');
    expect(signIn.account).not.toHaveBeenCalled();
    const member = await ask('asha@example.com', CODE);
    expect([wrong.statusCode, member.statusCode]).toEqual([404, 404]);
    const plain = (r: typeof wrong) => ({ ...r.json(), requestId: '', instance: '' });
    expect(plain(member)).toEqual(plain(wrong));
    expect(signIn.issue).not.toHaveBeenCalled();
  });

  it('stops after five wrong tries for an address, even for the right code, for 15 minutes', async () => {
    const { ask, later } = await setup();
    for (let i = 0; i < 5; i++) await ask('play-a@example.com', '111111');
    expect((await ask('play-a@example.com', CODE)).statusCode).toBe(404);
    later(15 * 60_000 + 1);
    expect((await ask('play-a@example.com', CODE)).statusCode).toBe(200);
  });

  it('does not exist without REVIEW_CODE, which must be six digits', async () => {
    const { ask, signIn } = await setup({});
    expect((await ask('play-a@example.com', CODE)).statusCode).toBe(404);
    expect(signIn.account).not.toHaveBeenCalled();
    expect(() => loadEnv({ NODE_ENV: 'test', REVIEW_CODE: '12345' })).toThrow();
  });

  it('asks Supabase Auth with the server key, and fails without a code from it', async () => {
    const calls: [string, RequestInit][] = [];
    const answer = (body: unknown, status = 200) =>
      supabaseReviewSignIn(null as never, 'https://x.supabase.co', 'service-key', (async (
        url: string,
        init: RequestInit,
      ) => {
        calls.push([url, init]);
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch);
    expect(await answer({ email_otp: '555555' }).issue('play-a@example.com')).toBe('555555');
    expect(calls[0]![0]).toBe('https://x.supabase.co/auth/v1/admin/generate_link');
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({
      type: 'magiclink',
      email: 'play-a@example.com',
    });
    await expect(answer({}, 500).issue('play-a@example.com')).rejects.toThrow('500');
  });
});
