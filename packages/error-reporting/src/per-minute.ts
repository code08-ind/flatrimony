/** True at most `max` times in any clock minute. */
export function perMinute(max: number, now: () => number = Date.now): () => boolean {
  let minute = -1;
  let used = 0;
  return () => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) {
      minute = current;
      used = 0;
    }
    used += 1;
    return used <= max;
  };
}
