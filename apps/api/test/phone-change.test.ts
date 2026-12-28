/**
 * Changing the phone number (FR-AUTH-03): the old number must be confirmed by a sign-in code at
 * most 5 minutes old; the new number must be an Indian mobile and not the current one. The grant
 * then lets the Send SMS hook text that number only (send-sms-hook.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { createIdentifierHasher } from '../src/lib/hashing.js';
import { memoryPhoneChangeRepository } from '../src/modules/auth/phone-change.js';

const NOW = 1_800_000_000_000;
let open: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(open.map((a) => a.close()));
  open = [];
});

async function setup(otpSecondsAgo: number) {
  const user = randomUUID();
  const repo = memoryPhoneChangeRepository({ [user]: '919812345678' });
  const app = await buildApp({
    env: loadEnv({
      NODE_ENV: 'test',
      APP_ENV: 'local',
      HASH_PEPPER: 'p'.repeat(32),
      SMS_PROVIDER: 'mock',
    }),
    jwtVerifier: async (token) => ({
      id: token.split('.')[0]!,
      appRole: 'user',
      otpAt: NOW / 1000 - otpSecondsAgo,
    }),
    phoneChangeRepo: repo,
    now: () => NOW,
  });
  open.push(app);
  const change = (newPhone: unknown, as: string | null = user) =>
    app.inject({
      method: 'POST',
      url: '/v1/me/phone-change',
      headers: as ? { authorization: `Bearer ${as}.t.t` } : {},
      payload: { newPhone },
    });
  return { user, repo, change };
}

describe('POST /v1/me/phone-change', () => {
  it('grants the change for exactly that number, for 10 minutes', async () => {
    const { user, repo, change } = await setup(60);
    expect((await change('+919900000000')).statusCode).toBe(204);
    const hash = createIdentifierHasher('p'.repeat(32))('phone', '+919900000000');
    expect(await repo.allows(user, hash, new Date(NOW + 9 * 60_000))).toBe(true);
    expect(await repo.allows(user, hash, new Date(NOW + 11 * 60_000))).toBe(false);
  });

  it('needs a fresh code to the current number (at most 5 minutes old)', async () => {
    const { change } = await setup(6 * 60);
    const res = await change('+919900000000');
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('auth.recent_login_required');
  });

  it('refuses the current number, non-Indian or malformed numbers, and signed-out calls', async () => {
    const { change } = await setup(60);
    expect((await change('+919812345678')).json().code).toBe('auth.phone_same');
    for (const bad of ['+14155550100', '9900000000', '+915900000000', 42])
      expect((await change(bad)).statusCode, String(bad)).toBe(422);
    expect((await change('+919900000000', null)).statusCode).toBe(401);
  });
});
