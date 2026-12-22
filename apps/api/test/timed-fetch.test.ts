import { describe, expect, it } from 'vitest';
import { timedFetch } from '../src/lib/timed-fetch.js';

describe('timedFetch', () => {
  it('gives up on a service that never answers, and keeps the caller’s own signal', async () => {
    const silent = ((_input, init) =>
      new Promise((_resolve, reject) => {
        const signal = init!.signal!;
        const stop = () => reject(signal.reason as Error);
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop);
      })) as typeof fetch;
    await expect(timedFetch(20, silent)('https://storage.test')).rejects.toThrow(/timeout/i);
    await expect(
      timedFetch(5000, silent)('https://storage.test', {
        signal: AbortSignal.abort(new Error('mine')),
      }),
    ).rejects.toThrow('mine');
  });
});
