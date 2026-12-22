import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import sharp from 'sharp';
import type { CreateFaceLivenessSessionCommand } from '@aws-sdk/client-rekognition';
import {
  CompareFacesCommand,
  DetectModerationLabelsCommand,
  GetFaceLivenessSessionResultsCommand,
} from '@aws-sdk/client-rekognition';
import { loadEnv } from '../src/env.js';
import type { RekognitionLike } from '../src/lib/aws-rekognition.js';
import { awsImageModerator, ImageModerationUnavailable } from '../src/lib/image-moderation-aws.js';
import { errorsPlugin } from '../src/plugins/errors.js';
import { awsLivenessProvider } from '../src/modules/verification/liveness-aws.js';
import {
  livenessCompleteRoutes,
  settleSelfie,
  type LivenessProvider,
  type SelfieRepository,
} from '../src/modules/verification/selfie.js';

const webp = () =>
  sharp({ create: { width: 16, height: 16, channels: 3, background: '#888' } })
    .webp()
    .toBuffer();

type Handler = (cmd: unknown) => unknown;
function fakeClient(handler: Handler): RekognitionLike & { sent: unknown[] } {
  const sent: unknown[] = [];
  return {
    sent,
    async send(cmd) {
      sent.push(cmd);
      const out = handler(cmd);
      if (out instanceof Error) throw out;
      return out;
    },
  };
}
const awsError = (name: string) => Object.assign(new Error('secret detail'), { name });

describe('the AWS photo check', () => {
  const run = async (handler: Handler) => {
    const client = fakeClient(handler);
    const verdict = await awsImageModerator(client).check({
      webp: await webp(),
      width: 16,
      height: 16,
    });
    return { verdict, client };
  };

  it('sends JPEG bytes and reads explicit labels and a face', async () => {
    const { verdict, client } = await run((cmd) =>
      cmd instanceof DetectModerationLabelsCommand
        ? {
            ModerationLabels: [{ Name: 'Explicit Nudity', ParentName: 'Explicit', Confidence: 91 }],
          }
        : { FaceDetails: [{ Confidence: 99 }] },
    );
    expect(verdict).toEqual({ explicit: true, hasFace: true });
    const bytes = (client.sent[0] as DetectModerationLabelsCommand).input.Image?.Bytes as Buffer;
    expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  });

  it('refuses by the parent category too, and ignores low confidence and other labels', async () => {
    const labels = (l: object[]) => (cmd: unknown) =>
      cmd instanceof DetectModerationLabelsCommand
        ? { ModerationLabels: l }
        : { FaceDetails: [{ Confidence: 50 }] };
    expect(
      (await run(labels([{ Name: 'Sex Toys', ParentName: 'Explicit', Confidence: 85 }]))).verdict,
    ).toEqual({
      explicit: true,
      hasFace: false,
    });
    expect(
      (await run(labels([{ Name: 'Explicit Nudity', Confidence: 70 }]))).verdict.explicit,
    ).toBe(false);
    expect(
      (await run(labels([{ Name: 'Swimwear or Underwear', Confidence: 99 }]))).verdict.explicit,
    ).toBe(false);
    expect((await run(() => ({}))).verdict).toEqual({ explicit: false, hasFace: false });
  });

  it('carries only the error name when AWS fails', async () => {
    const err = await run(() => awsError('ThrottlingException')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageModerationUnavailable);
    expect((err as Error).message).toBe('image moderation unavailable: ThrottlingException');
    // A route that checks a photo while the member waits answers 503 "try again", not 500.
    const app = Fastify();
    await app.register(errorsPlugin);
    app.get('/', async () => {
      throw err;
    });
    const res = await app.inject('/');
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('upstream.unavailable');
    expect(res.body).not.toContain('Throttling');
    await app.close();
  });
});

describe('the AWS liveness provider', () => {
  const NOW = Date.parse('2026-12-20T10:00:00Z');
  const make = (handler: Handler, photos: Buffer[] = []) => {
    const client = fakeClient(handler);
    const provider = awsLivenessProvider({
      client,
      webAppUrl: 'https://flatrimony.in/',
      loadPhotos: async () => photos,
      minConfidence: 80,
      minSimilarity: 90,
      now: () => NOW,
    });
    return { client, provider };
  };
  const success = (confidence: number) => ({
    Status: 'SUCCEEDED',
    Confidence: confidence,
    ReferenceImage: { Bytes: new Uint8Array([1, 2, 3]) },
  });

  it('starts a session without audit images and points at the website page', async () => {
    const { provider, client } = make(() => ({ SessionId: 'abc-123-session' }));
    const s = await provider.start({ verificationId: 'v1' });
    expect(s).toEqual({
      providerRef: 'abc-123-session',
      redirectUrl: 'https://flatrimony.in/en/liveness/abc-123-session',
      expiresAt: new Date(NOW + 3.5 * 60_000),
    });
    const hindi = await provider.start({ verificationId: 'v1', locale: 'hi' });
    expect(hindi.redirectUrl).toBe('https://flatrimony.in/hi/liveness/abc-123-session');
    const cmd = client.sent[0] as CreateFaceLivenessSessionCommand;
    expect(cmd.input).toMatchObject({
      ClientRequestToken: 'v1',
      Settings: { AuditImagesLimit: 0 },
    });
    expect(provider.clientCompletes).toBe(true);
  });

  it('start fails as unavailable (error name only)', async () => {
    const a = make(() => awsError('AccessDeniedException')).provider;
    await expect(a.start({ verificationId: 'v' })).rejects.toMatchObject({
      name: 'LivenessUnavailable',
      message: 'AccessDeniedException',
    });
    await expect(make(() => ({})).provider.start({ verificationId: 'v' })).rejects.toThrow(
      'NoSessionId',
    );
  });

  it('maps statuses', async () => {
    const r = (status: string) => make(() => ({ Status: status })).provider.result('s');
    expect(await r('CREATED')).toEqual({ state: 'pending' });
    expect(await r('IN_PROGRESS')).toEqual({ state: 'pending' });
    expect(await r('FAILED')).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(await r('EXPIRED')).toEqual({ state: 'failed', reason: 'provider_error' });
    // AWS forgets a session after 3 minutes.
    expect(await make(() => awsError('SessionNotFoundException')).provider.result('s')).toEqual({
      state: 'failed',
      reason: 'provider_error',
    });
    await expect(make(() => awsError('ThrottlingException')).provider.result('s')).rejects.toThrow(
      'ThrottlingException',
    );
  });

  it('a low confidence is not live and skips the face match', async () => {
    const { provider, client } = make(() => success(40), [await webp()]);
    expect(await provider.result('s')).toEqual({
      state: 'done',
      live: false,
      matchesPhotos: false,
    });
    expect(client.sent).toHaveLength(1);
  });

  it('a success without a reference image is a provider error', async () => {
    const { provider } = make(() => ({ Status: 'SUCCEEDED', Confidence: 99 }));
    expect(await provider.result('s')).toEqual({ state: 'failed', reason: 'provider_error' });
  });

  it('matches when a photo matches, trying the next after one that does not', async () => {
    let compares = 0;
    const { provider, client } = make(
      (cmd) => {
        if (cmd instanceof GetFaceLivenessSessionResultsCommand) return success(95);
        compares += 1;
        return { FaceMatches: compares === 2 ? [{ Similarity: 97 }] : [] };
      },
      [await webp(), await webp(), await webp()],
    );
    expect(await provider.result('s')).toEqual({ state: 'done', live: true, matchesPhotos: true });
    expect(client.sent.filter((c) => c instanceof CompareFacesCommand)).toHaveLength(2);
    const cmp = client.sent[1] as CompareFacesCommand;
    expect(cmp.input.SimilarityThreshold).toBe(90);
  });

  it('no match, no photos, an unreadable photo and a faceless photo are a mismatch', async () => {
    const noMatch = make(
      (c) =>
        c instanceof GetFaceLivenessSessionResultsCommand ? success(95) : { FaceMatches: [] },
      [await webp()],
    );
    expect(await noMatch.provider.result('s')).toMatchObject({ live: true, matchesPhotos: false });
    expect(await make(() => success(95), []).provider.result('s')).toMatchObject({
      matchesPhotos: false,
    });
    const bad = make(() => success(95), [Buffer.from('not an image')]);
    expect(await bad.provider.result('s')).toMatchObject({ matchesPhotos: false });
    const faceless = make(
      (c) =>
        c instanceof GetFaceLivenessSessionResultsCommand
          ? success(95)
          : awsError('InvalidParameterException'),
      [await webp()],
    );
    expect(await faceless.provider.result('s')).toMatchObject({ live: true, matchesPhotos: false });
  });

  it('a CompareFaces outage is unavailable, not a mismatch', async () => {
    const { provider } = make(
      (c) =>
        c instanceof GetFaceLivenessSessionResultsCommand
          ? success(95)
          : awsError('InternalServerError'),
      [await webp()],
    );
    await expect(provider.result('s')).rejects.toMatchObject({ name: 'LivenessUnavailable' });
  });
});

describe('settling a selfie attempt', () => {
  const repo = (pending: boolean) => {
    const finished: [string, string][] = [];
    const r: SelfieRepository = {
      readiness: async () => null,
      start: async () => undefined,
      findPending: async () => (pending ? { id: 'att' } : null),
      approvedPhotoPaths: async () => [],
      finish: async (id, outcome) => {
        finished.push([id, outcome]);
        return true;
      },
    };
    return { r, finished };
  };
  const provider = (result: () => Promise<unknown>): LivenessProvider => ({
    name: 'p',
    start: async () => {
      throw new Error('unused');
    },
    result: result as LivenessProvider['result'],
    clientCompletes: true,
  });
  const log = { info: vi.fn() };

  it('decides by the provider result', async () => {
    const cases: [unknown, string][] = [
      [{ state: 'done', live: true, matchesPhotos: true }, 'verified'],
      [{ state: 'done', live: false, matchesPhotos: false }, 'not_live'],
      [{ state: 'done', live: true, matchesPhotos: false }, 'face_mismatch'],
      [{ state: 'failed', reason: 'provider_error' }, 'provider_error'],
    ];
    for (const [result, outcome] of cases) {
      const { r, finished } = repo(true);
      expect(
        await settleSelfie(
          r,
          provider(async () => result),
          'ref',
          log,
        ),
      ).toBe('ok');
      expect(finished).toEqual([['att', outcome]]);
    }
  });

  it('does nothing while pending, unknown or already decided; reports an outage', async () => {
    for (const [pending, result] of [
      [true, { state: 'pending' }],
      [true, null],
      [false, { state: 'done', live: true, matchesPhotos: true }],
    ] as const) {
      const { r, finished } = repo(pending);
      expect(
        await settleSelfie(
          r,
          provider(async () => result),
          'ref',
          log,
        ),
      ).toBe('ok');
      expect(finished).toEqual([]);
    }
    const down = provider(async () => {
      const { LivenessUnavailable } = await import('../src/modules/verification/selfie.js');
      throw new LivenessUnavailable('x');
    });
    expect(await settleSelfie(repo(true).r, down, 'ref', log)).toBe('unavailable');
    const boom = provider(async () => {
      throw new Error('bug');
    });
    await expect(settleSelfie(repo(true).r, boom, 'ref', log)).rejects.toThrow('bug');
  });

  it('POST /v1/liveness/complete settles the attempt from the session id alone', async () => {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const { r, finished } = repo(true);
    await app.register(livenessCompleteRoutes, {
      prefix: '/v1',
      repo: r,
      provider: provider(async () => ({ state: 'done', live: true, matchesPhotos: true })),
    });
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/liveness/complete',
      payload: { sessionId: 'session-1234' },
    });
    expect(ok.statusCode).toBe(200);
    expect(finished).toEqual([['att', 'verified']]);
    const bad = await app.inject({ method: 'POST', url: '/v1/liveness/complete', payload: {} });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});

describe('AWS settings', () => {
  it('defaults to Mumbai and needs both keys or neither', () => {
    expect(loadEnv({ NODE_ENV: 'test' }).AWS_REGION).toBe('ap-south-1');
    expect(() => loadEnv({ NODE_ENV: 'test', AWS_ACCESS_KEY_ID: 'a' })).toThrow(/set together/);
    expect(() => loadEnv({ NODE_ENV: 'test', AWS_REGION: 'mumbai' })).toThrow();
    const env = loadEnv({
      NODE_ENV: 'test',
      LIVENESS_PROVIDER: 'aws',
      IMAGE_MODERATION_PROVIDER: 'aws',
    });
    expect([env.LIVENESS_MIN_CONFIDENCE, env.FACE_MATCH_MIN_SIMILARITY]).toEqual([80, 90]);
  });
});
