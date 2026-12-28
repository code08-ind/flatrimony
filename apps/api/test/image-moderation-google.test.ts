import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import {
  googleImageModerator,
  ImageModerationUnavailable,
} from '../src/lib/image-moderation-google.js';
import { errorsPlugin } from '../src/plugins/errors.js';

const photo = { webp: Buffer.from('webp bytes'), width: 16, height: 16 };

/** Answers the metadata server's token call, then Vision with `answer`. */
function vision(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return String(url).startsWith('http://metadata.google.internal/')
      ? Response.json({ access_token: 'tok', expires_in: 3600 })
      : answer();
  }) as typeof fetch;
  return { calls, moderator: googleImageModerator({ fetchImpl }) };
}
const annotated = (response: object) => () => Response.json({ responses: [response] });
const verdict = (response: object) => vision(annotated(response)).moderator.check(photo);

describe('the Google Vision photo check (FR-BIO-07)', () => {
  it('sends the photo once, for both answers, as the runtime service account', async () => {
    const { calls, moderator } = vision(
      annotated({
        safeSearchAnnotation: { adult: 'VERY_UNLIKELY', racy: 'LIKELY' },
        faceAnnotations: [{ detectionConfidence: 0.97 }],
      }),
    );
    expect(await moderator.check(photo)).toEqual({ explicit: false, hasFace: true });
    expect(calls.map((c) => c.url)).toEqual([
      expect.stringContaining('auth%2Fcloud-vision'),
      'https://vision.googleapis.com/v1/images:annotate',
    ]);
    const { init } = calls[1]!;
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok' });
    const { requests } = JSON.parse(String(init.body));
    expect(requests).toHaveLength(1);
    expect(Buffer.from(requests[0].image.content, 'base64')).toEqual(photo.webp);
    expect(requests[0].features.map((f: { type: string }) => f.type)).toEqual([
      'SAFE_SEARCH_DETECTION',
      'FACE_DETECTION',
    ]);
  });

  it('refuses likely adult content only; swimwear and doubt pass', async () => {
    for (const [adult, explicit] of [
      ['VERY_LIKELY', true],
      ['LIKELY', true],
      ['POSSIBLE', false],
      ['UNLIKELY', false],
    ] as const)
      expect(
        (await verdict({ safeSearchAnnotation: { adult, racy: 'VERY_LIKELY' } })).explicit,
        adult,
      ).toBe(explicit);
  });

  it('needs a clear face', async () => {
    const safeSearchAnnotation = { adult: 'UNLIKELY' };
    expect((await verdict({ safeSearchAnnotation })).hasFace).toBe(false);
    expect(
      (await verdict({ safeSearchAnnotation, faceAnnotations: [{ detectionConfidence: 0.4 }] }))
        .hasFace,
    ).toBe(false);
  });

  it('never lets a photo through without a clear answer', async () => {
    const unavailable = [
      annotated({}),
      annotated({ safeSearchAnnotation: { adult: 'UNKNOWN' } }),
      annotated({ safeSearchAnnotation: { adult: 'UNLIKELY' }, error: { code: 13 } }),
      () => Response.json({}),
      () => new Response('not json'),
      () => new Response('secret detail', { status: 403 }),
      () => Promise.reject(Object.assign(new Error('secret detail'), { name: 'TimeoutError' })),
    ];
    for (const answer of unavailable) {
      const err = await vision(answer)
        .moderator.check(photo)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ImageModerationUnavailable);
      expect((err as Error).message).not.toContain('secret');
    }
    // An explicit answer counts even when the face check failed.
    expect(
      (await verdict({ safeSearchAnnotation: { adult: 'LIKELY' }, error: { code: 13 } })).explicit,
    ).toBe(true);
  });

  it('a route that checks a photo while the member waits answers 503, not 500', async () => {
    const { moderator } = vision(() => new Response('', { status: 429 }));
    const app = Fastify();
    await app.register(errorsPlugin);
    app.get('/', () => moderator.check(photo));
    const res = await app.inject('/');
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('upstream.unavailable');
    expect(res.body).not.toContain('429');
    await app.close();
  });

  it('is chosen with IMAGE_MODERATION_PROVIDER=google; AWS is gone', () => {
    const env = (v: string) => loadEnv({ NODE_ENV: 'test', IMAGE_MODERATION_PROVIDER: v });
    expect(env('google').IMAGE_MODERATION_PROVIDER).toBe('google');
    expect(() => env('aws')).toThrow();
    expect(() => loadEnv({ NODE_ENV: 'test', LIVENESS_PROVIDER: 'aws' })).toThrow();
  });
});
