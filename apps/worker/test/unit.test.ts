import { describe, expect, it } from 'vitest';
import { loadEnv, workerId } from '../src/env.js';
import { createLogger, errorFields } from '../src/log.js';
import { backoffMinutes } from '../src/queue.js';
import { tasksFor } from '../src/schedule.js';

describe('configuration', () => {
  it('prefers the direct database URL and names missing settings without values', () => {
    expect(
      loadEnv({ DATABASE_URL_DIRECT: 'postgres://d', DATABASE_URL: 'postgres://p' }).databaseUrl,
    ).toBe('postgres://d');
    expect(loadEnv({ DATABASE_URL: 'postgres://p' }).databaseUrl).toBe('postgres://p');
    expect(() => loadEnv({})).toThrow(/DATABASE_URL_DIRECT/);
    expect(() =>
      loadEnv({ DATABASE_URL: 'postgres://p', SUPABASE_URL: 'not a url secret-value' }),
    ).toThrow(/SUPABASE_URL/);
    try {
      loadEnv({ DATABASE_URL: 'postgres://p', SUPABASE_URL: 'not a url secret-value' });
    } catch (err) {
      expect((err as Error).message).not.toContain('secret-value');
    }
  });

  it('names the worker after the Cloud Run execution, task and attempt, or the host and process', () => {
    const base = loadEnv({ DATABASE_URL: 'postgres://p' });
    expect(workerId(base, 42, 'laptop')).toBe('laptop-42');
    expect(
      workerId(
        loadEnv({
          DATABASE_URL: 'postgres://p',
          CLOUD_RUN_EXECUTION: 'worker-abc',
          CLOUD_RUN_TASK_INDEX: '0',
          CLOUD_RUN_TASK_ATTEMPT: '1',
        }),
      ),
    ).toBe('worker-abc/0/1');
  });

  it('keeps the run budget inside the 10-minute task timeout by default', () => {
    expect(loadEnv({ DATABASE_URL: 'postgres://p' }).WORKER_BUDGET_SECONDS).toBe(480);
  });

  it('never lets a run outlive the task timeout (a lock would go stale while held)', () => {
    expect(() => loadEnv({ DATABASE_URL: 'postgres://p', WORKER_BUDGET_SECONDS: '900' })).toThrow(
      /WORKER_BUDGET_SECONDS/,
    );
  });

  it('requires Storage settings outside local, so the upload sweep cannot be off silently', () => {
    const staging = { DATABASE_URL: 'postgres://p', APP_ENV: 'staging' };
    expect(() => loadEnv(staging)).toThrow(/SUPABASE_URL/);
    expect(
      loadEnv({
        ...staging,
        SUPABASE_URL: 'https://x.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
      }).APP_ENV,
    ).toBe('staging');
    expect(loadEnv({ DATABASE_URL: 'postgres://p' }).SUPABASE_URL).toBeUndefined(); // local: optional
  });
});

describe('logging', () => {
  it('writes one JSON line with severity and message, filtered by level', () => {
    const lines: string[] = [];
    const log = createLogger('info', (l) => lines.push(l), { worker: 'w1' });
    log.debug('hidden');
    log.warn('released stale job locks', { count: 2 });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      severity: 'WARNING',
      message: 'released stale job locks',
      worker: 'w1',
      count: 2,
    });
  });

  it('hands error lines, and only those, to the error reports', () => {
    const errors: unknown[] = [];
    const log = createLogger(
      'info',
      () => undefined,
      { mode: 'daily' },
      (m, f) => errors.push([m, f]),
    );
    log.warn('job failed');
    log.error('task failed', { task: 'purge' });
    expect(errors).toEqual([['task failed', { mode: 'daily', task: 'purge' }]]);
  });

  it('logs errors by name and a bounded message', () => {
    const fields = errorFields(new TypeError('x'.repeat(2000)));
    expect(fields.err).toBe('TypeError');
    expect(fields.errMessage).toHaveLength(500);
    expect(errorFields('plain').err).toBe('Error');
  });
});

describe('backoff (docs/04 §11)', () => {
  it('waits 2^attempts minutes, at most a day', () => {
    expect([1, 2, 3, 5].map(backoffMinutes)).toEqual([2, 4, 8, 32]);
    expect(backoffMinutes(20)).toBe(24 * 60);
  });
});

describe('safety text retries (T16.1)', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    SUPABASE_URL: 'https://x.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'k',
    FIELD_ENCRYPTION_KEY: `v1:${Buffer.alloc(32, 1).toString('base64')}`,
    WEB_APP_URL: 'https://app.example.com',
  };
  const whatsapp = {
    SMS_PROVIDER: 'whatsapp',
    WHATSAPP_ACCESS_TOKEN: 'a',
    WHATSAPP_PHONE_NUMBER_ID: '1',
    WHATSAPP_OTP_TEMPLATE: 'o',
    WHATSAPP_SAFETY_VISIT_TEMPLATE: 'v',
    WHATSAPP_SAFETY_SOS_TEMPLATE: 's',
  };
  const retries = (env: Record<string, string>) =>
    tasksFor(loadEnv({ ...base, ...env })).tasks.tick.some((t) => t.name === 'safety.alerts');

  it('run in every environment with a real provider, and with the mock only in local', () => {
    expect(retries({ APP_ENV: 'local' })).toBe(true);
    expect(retries({ APP_ENV: 'staging' })).toBe(false);
    expect(retries({ APP_ENV: 'production' })).toBe(false);
    expect(retries({ APP_ENV: 'staging', ...whatsapp })).toBe(true);
    expect(retries({ APP_ENV: 'production', ...whatsapp })).toBe(true);
  });

  it('refuse to start without a route for an SOS', () => {
    const noSos = { ...whatsapp, WHATSAPP_SAFETY_SOS_TEMPLATE: undefined };
    expect(() => loadEnv({ ...base, ...noSos })).toThrow(/WHATSAPP_SAFETY_SOS_TEMPLATE/);
  });
});
