import { describe, expect, it, vi } from 'vitest';
import {
  LivenessUnavailable,
  settleSelfie,
  type LivenessProvider,
  type SelfieRepository,
} from '../src/modules/verification/selfie.js';

describe('settling a selfie attempt', () => {
  const repo = (pending: boolean) => {
    const finished: [string, string][] = [];
    const r: SelfieRepository = {
      readiness: async () => null,
      start: async () => undefined,
      findPending: async () => (pending ? { id: 'att' } : null),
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
      throw new LivenessUnavailable('x');
    });
    expect(await settleSelfie(repo(true).r, down, 'ref', log)).toBe('unavailable');
    const boom = provider(async () => {
      throw new Error('bug');
    });
    await expect(settleSelfie(repo(true).r, boom, 'ref', log)).rejects.toThrow('bug');
  });
});
