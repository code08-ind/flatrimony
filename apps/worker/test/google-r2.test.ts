/** The worker's calls to Google Play's voided purchases and to Cloudflare R2, over a fake network. */
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import { tasksFor } from '../src/schedule.js';
import { r2Videos } from '../src/storage.js';
import { googleVoidedPurchases } from '../src/tasks/play-refunds.js';

const key = JSON.stringify({
  client_email: 'worker@test.iam.gserviceaccount.com',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }),
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const signal = new AbortController().signal;

describe('Google voided purchases', () => {
  const client = (answer: (url: globalThis.URL) => Response) => {
    const seen: globalThis.URL[] = [];
    const fetchImpl = (async (input: string | globalThis.URL | Request) => {
      const url = new globalThis.URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === 'oauth2.googleapis.com')
        return json({ access_token: 't', expires_in: 3600 });
      seen.push(url);
      return answer(url);
    }) as typeof fetch;
    return {
      seen,
      play: googleVoidedPurchases({
        packageName: 'in.flatrimony.app',
        serviceAccountJson: key,
        fetchImpl,
        now: () => Date.parse('2026-12-22T00:00:00Z'),
      }),
    };
  };

  it('reads every page of the last 29 days, one-time products only', async () => {
    const { seen, play } = client((url) =>
      url.searchParams.get('token') === 'next'
        ? json({ voidedPurchases: [{ orderId: 'GPA.2' }, { orderId: 'GPA.1' }, {}] })
        : json({
            voidedPurchases: [{ orderId: 'GPA.1' }],
            tokenPagination: { nextPageToken: 'next' },
          }),
    );
    expect(await play.voidedOrders(signal)).toEqual(['GPA.1', 'GPA.2']);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.pathname).toBe(
      '/androidpublisher/v3/applications/in.flatrimony.app/purchases/voidedpurchases',
    );
    expect(seen[0]!.searchParams.get('type')).toBe('0');
    expect(Number(seen[0]!.searchParams.get('startTime'))).toBe(Date.parse('2026-11-23T00:00:00Z'));
  });

  it('nothing voided is an empty list; an error or endless pages fail the task', async () => {
    expect(await client(() => json({})).play.voidedOrders(signal)).toEqual([]);
    await expect(client(() => json({}, 403)).play.voidedOrders(signal)).rejects.toThrow('403');
    await expect(
      client(() => json({ tokenPagination: { nextPageToken: 'again' } })).play.voidedOrders(signal),
    ).rejects.toThrow('too many pages');
  });

  it('runs only with Google Play set up, which needs the package name', () => {
    const base = { DATABASE_URL: 'postgres://x' };
    const on = (env: object) =>
      tasksFor(loadEnv({ ...base, ...env })).tasks.tick.some(
        (t) => t.name === 'payments.play-refunds',
      );
    expect(on({})).toBe(false);
    expect(on({ PLAY_BILLING_PROVIDER: 'mock' })).toBe(false);
    expect(on({ PLAY_BILLING_PROVIDER: 'google', GOOGLE_PLAY_PACKAGE_NAME: 'a.b' })).toBe(true);
    expect(() => loadEnv({ ...base, PLAY_BILLING_PROVIDER: 'google' })).toThrow(
      'GOOGLE_PLAY_PACKAGE_NAME',
    );
  });
});

describe('walkthrough videos in R2', () => {
  it('deletes each object, signed; a missing one is done; an error is thrown', async () => {
    const calls: { url: string; method: string; auth: boolean }[] = [];
    let status = 204;
    const videos = r2Videos({
      endpoint: 'https://acc.r2.cloudflarestorage.com/',
      region: 'auto',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      bucket: 'walks',
      fetchImpl: (async (req: Request) => {
        calls.push({
          url: req.url,
          method: req.method,
          auth: (req.headers.get('authorization') ?? '').startsWith('AWS4-HMAC-SHA256'),
        });
        return new Response(null, { status });
      }) as unknown as typeof fetch,
    });
    await videos.remove(['room/a.mp4', 'room/b.mp4']);
    expect(calls).toEqual([
      {
        url: 'https://acc.r2.cloudflarestorage.com/walks/room/a.mp4',
        method: 'DELETE',
        auth: true,
      },
      {
        url: 'https://acc.r2.cloudflarestorage.com/walks/room/b.mp4',
        method: 'DELETE',
        auth: true,
      },
    ]);
    status = 404;
    await videos.remove(['room/gone.mp4']);
    status = 503;
    await expect(videos.remove(['room/a.mp4'])).rejects.toThrow('503');
  });
});
