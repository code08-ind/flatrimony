/**
 * Waiting for a photo the API processes in the background (T1.14 `media.process`; docs/05 §8.3,
 * §8.6). It is usually ready within a second: ask after half a second, then a second, then every
 * 2 seconds (gentle on the per-member rate limit), for up to 45 seconds.
 */
export const POLL_DELAYS_MS = [500, 1_000, 2_000] as const;
export const POLL_FOR_MS = 45_000;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Upload = { status: 'processing' | 'done' | 'failed' };

/**
 * Calls `read` until the upload is done or failed (its last answer), or `'timeout'`. A failed read
 * (offline for a moment, a 5xx) is just asked again.
 */
export async function pollUpload<T extends Upload>(
  read: () => Promise<T | null>,
  forMs: number = POLL_FOR_MS,
): Promise<T | 'timeout'> {
  const deadline = Date.now() + forMs;
  for (let attempt = 0; ; attempt++) {
    await pause(POLL_DELAYS_MS[Math.min(attempt, POLL_DELAYS_MS.length - 1)]!);
    const upload = await read().catch(() => null);
    if (upload && upload.status !== 'processing') return upload;
    if (Date.now() >= deadline) return 'timeout';
  }
}
