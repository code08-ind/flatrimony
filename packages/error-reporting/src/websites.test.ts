import { describe, expect, it, vi } from 'vitest';
import { reportBrowserError, startBrowserReports } from './browser.js';
import { forwardErrorReport } from './tunnel.js';

const DSN = 'https://public@o1.ingest.example.test/42';
const envelope = (dsn = DSN, type = 'event') =>
  `${JSON.stringify({ event_id: 'e', dsn })}\n${JSON.stringify({ type })}\n{}`;
const post = (body: string) =>
  new Request('https://site.test/api/error-reports', { method: 'POST', body });

describe('forwardErrorReport', () => {
  it('passes our own error events to our project', async () => {
    const send = vi.fn(async () => new Response('{}'));
    expect((await forwardErrorReport(post(envelope()), DSN, send)).status).toBe(200);
    expect(send).toHaveBeenCalledWith(
      'https://o1.ingest.example.test/api/42/envelope/',
      expect.objectContaining({ method: 'POST', body: envelope() }),
    );
  });

  it.each([
    ['another project', envelope('https://x@evil.test/1'), DSN, 400],
    ['something other than an error', envelope(DSN, 'transaction'), DSN, 400],
    ['text that is not a report', 'hello', DSN, 400],
    ['too much data', envelope() + 'x'.repeat(200_001), DSN, 413],
    ['anything while reports are off', envelope(), undefined, 404],
    ['anything with a broken DSN', envelope('nope'), 'nope', 404],
  ])('refuses %s', async (_name, body, dsn, status) => {
    const send = vi.fn();
    expect((await forwardErrorReport(post(body), dsn, send)).status).toBe(status);
    expect(send).not.toHaveBeenCalled();
  });

  it('answers 502 when Sentry fails or cannot be reached', async () => {
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    const refused = vi.fn(async () => new Response(null, { status: 500 }));
    expect((await forwardErrorReport(post(envelope()), DSN, down)).status).toBe(502);
    expect((await forwardErrorReport(post(envelope()), DSN, refused)).status).toBe(502);
  });
});

describe('browser reports', () => {
  it('a download that fails breaks nothing and can be tried again', async () => {
    const blocked = vi.fn(async () => {
      throw new Error('blocked');
    });
    startBrowserReports('web', { dsn: DSN, environment: 'test' }, blocked);
    reportBrowserError(new Error('x'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    startBrowserReports('web', { dsn: DSN, environment: 'test' }, blocked);
    expect(blocked).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('load nothing without a DSN, start once with one, and send only cleaned errors', async () => {
    const integration = () => ({ name: 'x' });
    const sentry = {
      init: vi.fn(),
      captureException: vi.fn(),
      functionToStringIntegration: integration,
      globalHandlersIntegration: integration,
      linkedErrorsIntegration: integration,
      dedupeIntegration: integration,
      httpContextIntegration: integration,
    };
    const load = vi.fn(async () => sentry as never);
    startBrowserReports('web', undefined, load);
    reportBrowserError(new Error('nobody listens'));
    expect(load).not.toHaveBeenCalled();

    startBrowserReports('web', { dsn: DSN, environment: 'test' }, load);
    startBrowserReports('web', { dsn: DSN, environment: 'test' }, load);
    reportBrowserError(Object.assign(new Error('from the server'), { digest: '1' }));
    const error = new Error('x');
    reportBrowserError(error);
    await vi.waitFor(() => expect(sentry.captureException).toHaveBeenCalledWith(error));
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    const options = sentry.init.mock.calls[0]![0];
    expect(options).toMatchObject({ dsn: DSN, tunnel: '/api/error-reports' });
    expect(options.beforeSend({ user: { id: 'u' }, level: 'error' })).toEqual({ level: 'error' });
    for (let i = 0; i < 20; i += 1) options.beforeSend({});
    expect(options.beforeSend({})).toBeNull();
  });
});
