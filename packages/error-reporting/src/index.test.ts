import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/node';
import { perMinute } from './per-minute.js';
import { reportLogLine, startErrorReporting, type ErrorReporter } from './index.js';

const sent: string[] = [];
let reporter: ErrorReporter;

beforeAll(() => {
  reporter = startErrorReporting({
    service: 'api',
    dsn: 'https://public@o1.ingest.example.test/1',
    environment: 'test',
    release: 'api-00001',
    maxPerMinute: 5,
    transport: (options) =>
      Sentry.createTransport(options, async (request) => {
        sent.push(
          typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body),
        );
        return { statusCode: 200 };
      }),
  });
});
afterAll(async () => {
  await Sentry.close();
});

/** What was sent by `act`, as text (a Sentry envelope: JSON lines). */
async function sentBy(act: () => void): Promise<string> {
  sent.length = 0;
  act();
  await reporter.flush();
  return sent.join('\n');
}

describe('error reports', () => {
  it('send the error, the service and the release, and no personal data', async () => {
    const out = await sentBy(() =>
      reportLogLine(reporter, 'unhandled error', {
        err: new TypeError('no match for +919812345678'),
        requestId: 'req_1',
        route: '/v1/me',
        userId: 'user-7',
        body: { note: 'my address' },
      }),
    );
    expect(out).toContain('TypeError');
    expect(out).toContain('"release":"api-00001"');
    expect(out).toContain('"service":"api"');
    expect(out).toContain('"requestId":"req_1"');
    for (const secret of ['9812345678', 'user-7', 'my address', 'server_name'])
      expect(out).not.toContain(secret);
  });

  it('send a database error by its code and constraint', async () => {
    const out = await sentBy(() =>
      reportLogLine(reporter, 'unhandled error', {
        err: {
          type: 'DatabaseError',
          code: '23505',
          constraint: 'profiles_pkey',
          stack: '    at q (/app/db.js:1:2)',
        },
      }),
    );
    expect(out).toContain('DatabaseError');
    expect(out).toContain('unhandled error 23505 profiles_pkey');
  });

  it('send a logged problem grouped by its message and kind', async () => {
    const out = await sentBy(() =>
      reportLogLine(reporter, 'OTP SMS failed', { provider: 'whatsapp', error: 'TimeoutError' }),
    );
    expect(out).toContain('"fingerprint":["api","OTP SMS failed","","","whatsapp","TimeoutError"]');
  });

  it('leave out SOS, safety reports and the dead-job reminder, which have their own alerts', async () => {
    const out = await sentBy(() => {
      reportLogLine(reporter, 'SOS raised', { event: 'safety.sos' });
      reportLogLine(reporter, 'jobs out of attempts', { alert: 'jobs.dead', kind: 'x' });
    });
    expect(out).toBe('');
  });

  it('stop at the limit a minute', async () => {
    const out = await sentBy(() => {
      for (let i = 0; i < 10; i += 1) reporter.problem(`problem ${i}`);
    });
    expect(out).not.toContain('problem 9');
  });
});

describe('without a DSN', () => {
  it('nothing starts and every call is harmless', async () => {
    const init = vi.fn();
    const off = startErrorReporting({
      service: 'web',
      dsn: undefined,
      environment: 'local',
      transport: init,
    });
    off.error(new Error('x'));
    off.problem('x');
    await off.flush();
    expect(init).not.toHaveBeenCalled();
  });
});

describe('perMinute', () => {
  it('starts again each minute', () => {
    let now = 0;
    const allowed = perMinute(1, () => now);
    expect([allowed(), allowed()]).toEqual([true, false]);
    now = 60_000;
    expect(allowed()).toBe(true);
  });
});
