import { afterEach, describe, expect, it, vi } from 'vitest';
import { POLL_DELAYS_MS, pollUpload } from '../src/poll-upload.js';

type U = { status: 'processing' | 'done' | 'failed'; n: number };

describe('pollUpload (T1.14)', () => {
  afterEach(() => vi.useRealTimers());

  it('waits 0.5 s, 1 s, then every 2 s, and stops once the upload is done', async () => {
    vi.useFakeTimers();
    const answers: (U | null)[] = [
      { status: 'processing', n: 1 },
      null, // a failed read is asked again
      { status: 'processing', n: 3 },
      { status: 'done', n: 4 },
    ];
    const read = vi.fn(async () => answers.shift() ?? null);
    const result = pollUpload<U>(read);
    for (const ms of [500, 1_000, 2_000, 2_000]) await vi.advanceTimersByTimeAsync(ms);
    expect(await result).toEqual({ status: 'done', n: 4 });
    expect(read).toHaveBeenCalledTimes(4);
    expect(POLL_DELAYS_MS).toEqual([500, 1_000, 2_000]);
  });

  it('returns a failure as soon as it is known; a thrown read is asked again', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const result = pollUpload<U>(async () => {
      calls += 1;
      if (calls === 1) throw new Error('offline');
      return { status: 'failed', n: calls };
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await result).toEqual({ status: 'failed', n: 2 });
  });

  it('gives up with "timeout" after the time allowed', async () => {
    vi.useFakeTimers();
    const result = pollUpload<U>(async () => ({ status: 'processing', n: 0 }), 5_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe('timeout');
  });
});
