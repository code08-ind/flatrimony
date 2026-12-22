/** `fetch` that gives up: a storage service that stops answering must not hold requests open. */
export function timedFetch(ms: number, inner: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const limit = AbortSignal.timeout(ms);
    return inner(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit,
    });
  };
}
