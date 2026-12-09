/**
 * POST /v1/waitlist (T0.4): validation (known areas only), one entry per contact (phone formats and email +tags
 * alike), the same answer for every outcome, the hidden bot field, the per-IP limit, and no
 * contact in the logs.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { RATE_LIMITS, WAITLIST_NOTICE_VERSION } from '@flatrimony/shared';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { inMemorySystemRepository } from '../src/modules/system/repository.js';
import { memoryWaitlistRepository } from '../src/modules/waitlist/repository.js';

let open: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(open.map((a) => a.close()));
  open = [];
});

async function setup() {
  const repo = memoryWaitlistRepository();
  const logs: string[] = [];
  const app = await buildApp({
    env: loadEnv({ NODE_ENV: 'test', HASH_PEPPER: randomBytes(32).toString('base64') }),
    waitlistRepo: () => repo,
    systemRepo: inMemorySystemRepository({
      reference: {
        areas: [
          {
            id: 1,
            slug: 'noida-sector-62',
            name: 'Sector 62',
            city: 'noida',
            centroid: { lat: 28.627, lng: 77.365 },
          },
        ],
        habitTags: [],
        scenarioQuestions: [],
        products: [],
      },
    }),
    logStream: { write: (line) => void logs.push(line) },
  });
  open.push(app);
  return { app, repo, logs };
}

const join = (app: FastifyInstance, body: object) =>
  app.inject({ method: 'POST', url: '/v1/waitlist', payload: body });
const base = {
  contact: '98765 43210',
  persona: 'professional',
  areaSlug: 'noida-sector-62',
  budget: '18k_25k',
  locale: 'en',
};

describe('POST /v1/waitlist', () => {
  it('joins once per contact, whatever its format, with the same answer each time', async () => {
    const { app, repo } = await setup();
    const first = await join(app, base);
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ status: 'joined' });
    const again = await join(app, { ...base, contact: '+91 9876543210', persona: 'relocating' });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ status: 'joined' });
    expect(repo.entries.size).toBe(1);
    const [entry] = [...repo.entries.values()];
    expect(entry).toMatchObject({
      contact: { kind: 'phone', value: '+919876543210' },
      persona: 'relocating',
      noticeVersion: WAITLIST_NOTICE_VERSION,
    });

    await join(app, { ...base, contact: 'asha+flats@example.com' });
    await join(app, { ...base, contact: 'ASHA@example.com' });
    expect(repo.entries.size).toBe(2); // one mailbox, one entry
  });

  it('refuses what is not a contact, a persona or a band, and unknown fields', async () => {
    const { app, repo } = await setup();
    for (const body of [
      { ...base, contact: '12345' },
      { ...base, persona: 'landlord' },
      { ...base, persona: 'broker' },
      { ...base, budget: '1_lakh' },
      { ...base, areaSlug: 'Not A Slug' },
      { ...base, areaSlug: 'zzz-not-an-area' },
      { ...base, locale: 'fr' },
      { ...base, phone: '9876543210' },
    ])
      expect((await join(app, body)).statusCode, JSON.stringify(body)).toBe(422);
    expect(repo.entries.size).toBe(0);
  });

  it('accepts "somewhere else" and no budget', async () => {
    const { app, repo } = await setup();
    expect((await join(app, { ...base, areaSlug: null, budget: null })).statusCode).toBe(202);
    expect([...repo.entries.values()][0]).toMatchObject({ areaSlug: null, budget: null });
  });

  it('drops what fills in the hidden field, with the same answer', async () => {
    const { app, repo } = await setup();
    const res = await join(app, { ...base, website: 'https://spam.example' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'joined' });
    expect(repo.entries.size).toBe(0);
  });

  it('limits joins per IP', async () => {
    const { app } = await setup();
    for (let i = 0; i < RATE_LIMITS.waitlist.limit; i += 1)
      expect((await join(app, { ...base, contact: `98765${String(43210 + i)}` })).statusCode).toBe(
        202,
      );
    expect((await join(app, { ...base, contact: '9876500000' })).statusCode).toBe(429);
  });

  it('never logs the contact', async () => {
    const { app, logs } = await setup();
    await join(app, base);
    await join(app, { ...base, contact: 'asha@example.com' });
    const text = logs.join('\n');
    expect(text).not.toMatch(/98765|43210|asha@|example\.com/);
    expect(text).toMatch(/"event":"waitlist.joined"/);
  });
});

describe('waitlist hashes', () => {
  it('differ from account, ban and work-email hashes of the same contact', async () => {
    const { createIdentifierHasher } = await import('../src/lib/hashing.js');
    const hash = createIdentifierHasher(randomBytes(32).toString('base64'));
    expect(hash('waitlist_phone', '+919876543210').equals(hash('phone', '+919876543210'))).toBe(
      false,
    );
    expect(hash('waitlist_email', 'a@b.in').equals(hash('email', 'a@b.in'))).toBe(false);
    // Same canonical forms: 91… and +91… are one entry.
    expect(
      hash('waitlist_phone', '919876543210').equals(hash('waitlist_phone', '+919876543210')),
    ).toBe(true);
  });
});
