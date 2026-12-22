import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ErrorReporter } from '@flatrimony/error-reporting';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { serializeError } from '../src/plugins/logging.js';

const lines: string[] = [];
const reported: unknown[][] = [];
const errorReporter: ErrorReporter = {
  error: (...args) => void reported.push(['error', ...args]),
  problem: (...args) => void reported.push(['problem', ...args]),
  flush: async () => undefined,
};
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({
    env: loadEnv({ NODE_ENV: 'test' }),
    logStream: { write: (line) => void lines.push(line) },
    errorReporter,
  });
  app.get('/test/boom/:id', async () => {
    throw new TypeError('no match for +919812345678');
  });
  app.get('/test/database', async () => {
    throw Object.assign(new Error('duplicate key'), {
      code: '23505',
      severity: 'ERROR',
      constraint: 'profiles_pkey',
      detail: 'Key (phone)=(+919812345678) already exists',
    });
  });
});
afterAll(() => app.close());

/** The log lines and reports of one request. */
async function request(url: string, headers: Record<string, string> = {}) {
  lines.length = 0;
  reported.length = 0;
  const res = await app.inject({ method: 'GET', url, headers });
  const logs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { res, logs, text: lines.join('') };
}

describe('request logs (docs/03 §13.1)', () => {
  it('one line in the shape Cloud Logging reads, with the route and not the address', async () => {
    const { logs, text } = await request('/v1/nowhere?q=my+office', {
      'x-app-platform': 'android',
      'x-app-version': '0.1.0',
      'x-request-id': 'abc-1',
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      severity: 'INFO',
      message: 'request completed',
      requestId: 'abc-1',
      method: 'GET',
      route: 'not_found',
      status: 404,
      latencyMs: expect.any(Number),
      platform: 'android',
      appVersion: '0.1.0',
    });
    expect(Number.isNaN(Date.parse(String(logs[0]!.time)))).toBe(false);
    expect(text).not.toContain('office');
  });

  it('ignores labels no app would send', async () => {
    const { logs } = await request('/v1/nowhere', { 'x-app-version': 'call +91 98123 45678' });
    expect(logs[0]).not.toHaveProperty('appVersion');
  });

  it('leaves healthy health checks out', async () => {
    expect((await request('/healthz')).logs).toEqual([]);
  });
});

describe('errors', () => {
  it('are logged as errors and reported, without the personal data in their message', async () => {
    const { res, logs, text } = await request('/test/boom/42');
    expect(res.statusCode).toBe(500);
    expect(logs[0]).toMatchObject({
      severity: 'ERROR',
      message: 'unhandled error',
      err: { type: 'TypeError', message: 'no match for [number]' },
    });
    expect(logs[1]).toMatchObject({ route: '/test/boom/:id', status: 500 });
    expect(text).not.toContain('9812345678');
    expect(reported).toEqual([
      ['error', expect.any(TypeError), { requestId: res.headers['x-request-id'] }],
    ]);
  });

  it('from the database are reported by code and constraint only', async () => {
    const { text } = await request('/test/database');
    expect(text).not.toContain('9812345678');
    expect(String(reported[0]![1])).toBe('DatabaseError: unhandled error 23505 profiles_pkey');
    expect(JSON.stringify(reported)).not.toContain('9812345678');
  });

  it('a failing report never breaks the answer', async () => {
    const error = errorReporter.error;
    errorReporter.error = () => {
      throw new Error('sentry down');
    };
    try {
      const { res, logs } = await request('/test/boom/1');
      expect(res.statusCode).toBe(500);
      expect(logs).toHaveLength(2);
    } finally {
      errorReporter.error = error;
    }
  });

  it('keep their code; other values pass through', () => {
    expect(serializeError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toMatchObject({
      code: 'ECONNRESET',
    });
    expect(serializeError('TimeoutError')).toBe('TimeoutError');
  });
});

describe('SENTRY_DSN', () => {
  it('may be empty, and must be a URL otherwise', () => {
    expect(loadEnv({ NODE_ENV: 'test', SENTRY_DSN: ' ' }).SENTRY_DSN).toBeUndefined();
    expect(() => loadEnv({ NODE_ENV: 'test', SENTRY_DSN: 'nope' })).toThrow();
  });
});
