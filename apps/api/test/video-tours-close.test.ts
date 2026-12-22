/**
 * Rooms of live video tours are closed when a tour ends, is swept after expiring, or is seen
 * expired by a member; a failed close is logged by status and not recorded (the worker retries);
 * 100ms failures answer 503 (T16.4). In-memory repository, no network.
 */
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.js';
import { hmsVideoProvider } from '../src/modules/video-tours/hms.js';
import {
  videoTourRoutes,
  type VideoProvider,
  type VideoTourRepository,
} from '../src/modules/video-tours/routes.js';

const ME = '11111111-1111-4111-8111-111111111111';
const MATCH = '22222222-2222-4222-8222-222222222222';

function setup(opts: { closeFails?: boolean; swept?: string[]; expired?: string[] }) {
  const closed: string[] = [];
  const recorded: string[] = [];
  const row = {
    id: '33333333-3333-4333-8333-333333333333',
    startedBy: ME,
    startedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    roomRef: 'room-new',
  };
  const repo: VideoTourRepository = {
    chat: async () => ({ open: true, relocating: true, otherId: 'other' }),
    current: async () => null,
    start: async () => ({ row, swept: opts.swept ?? [] }),
    endExpired: async () => opts.expired ?? [],
    markClosed: async (r) => void recorded.push(r),
    end: async () => 'room-ended',
    displayName: async () => 'A',
  };
  const provider: VideoProvider = {
    name: 'test',
    createRoom: async () => ({ roomRef: 'room-new' }),
    joinUrl: async (r, u) => `https://x/${r}/${u.length}`,
    closeRoom: async (r) => {
      if (opts.closeFails) throw Object.assign(new Error('x'), { name: 'HmsError', status: 500 });
      closed.push(r);
    },
  };
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('requireUser', async (req: { user: unknown }) => {
    req.user = { id: ME };
  });
  app.decorateRequest('user', null);
  const warn = vi.spyOn(app.log, 'warn');
  void app.register(videoTourRoutes, { repo, provider, prefix: '/v1' });
  return { app, closed, recorded, warn };
}

describe('closing video rooms', () => {
  it('closes and records the rooms swept when a new tour starts', async () => {
    const t = setup({ swept: ['old-1', 'old-2'] });
    const res = await t.app.inject({ method: 'POST', url: `/v1/matches/${MATCH}/video-tours` });
    expect(res.statusCode).toBe(201);
    expect(t.closed).toEqual(['old-1', 'old-2']);
    expect(t.recorded).toEqual(['old-1', 'old-2']);
  });

  it('closes the rooms of expired tours when a member looks', async () => {
    const t = setup({ expired: ['gone'] });
    const res = await t.app.inject({ method: 'GET', url: `/v1/matches/${MATCH}/video-tour` });
    expect(res.statusCode).toBe(200);
    expect(t.closed).toEqual(['gone']);
    expect(t.recorded).toEqual(['gone']);
  });

  it('ends a tour, closes its room and records it', async () => {
    const t = setup({});
    const res = await t.app.inject({ method: 'POST', url: `/v1/matches/${MATCH}/video-tours/end` });
    expect(res.statusCode).toBe(204);
    expect(t.recorded).toEqual(['room-ended']);
  });

  it('leaves a room it could not close unrecorded, for the worker', async () => {
    const t = setup({ closeFails: true });
    const res = await t.app.inject({ method: 'POST', url: `/v1/matches/${MATCH}/video-tours/end` });
    expect(res.statusCode).toBe(204);
    expect(t.recorded).toEqual([]);
  });
});

describe('the 100ms adapter', () => {
  const cfg = {
    accessKey: 'a',
    appSecret: 'b',
    templateId: 'c',
    subdomain: 'd',
    fetch: (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch,
  };
  it('answers 503 for a vendor failure on create and join, and keeps the status on close', async () => {
    const p = hmsVideoProvider(cfg);
    await expect(p.createRoom(30)).rejects.toMatchObject({ code: 'upstream.unavailable' });
    await expect(p.joinUrl('!!', 'u')).rejects.toMatchObject({ code: 'upstream.unavailable' });
    await expect(p.closeRoom('abcdefgh12')).rejects.toMatchObject({ status: 500 });
  });
});

describe('env', () => {
  it('hms needs its settings and a plain subdomain; production refuses the mock', () => {
    expect(() => loadEnv({ APP_ENV: 'local', VIDEO_PROVIDER: 'hms' })).toThrow(/HMS_ACCESS_KEY/);
    expect(() =>
      loadEnv({
        APP_ENV: 'local',
        VIDEO_PROVIDER: 'hms',
        HMS_ACCESS_KEY: 'a',
        HMS_APP_SECRET: 'b',
        HMS_TEMPLATE_ID: 'c',
        HMS_SUBDOMAIN: 'bad.host/x',
      }),
    ).toThrow();
    expect(() => loadEnv({ APP_ENV: 'production', VIDEO_PROVIDER: 'mock' })).toThrow();
  });
});
