/**
 * Receives the browser's error reports on our own site and passes them to Sentry. The browser
 * then talks to nobody new (the Content Security Policy stays as it is) and Sentry sees this server's
 * address, not the member's.
 */
import { perMinute } from './per-minute.js';

const MAX_BYTES = 200_000;
/** From all visitors together, to this process: an outage must not use up the monthly quota. */
const allowed = perMinute(60);

const answer = (status: number) =>
  new Response(null, { status, headers: { 'cache-control': 'no-store' } });

/** Where a DSN's events go, or null for something that is not a DSN. */
function envelopeUrl(dsn: string): string | null {
  try {
    const url = new URL(dsn);
    const project = url.pathname.replace(/^\/+/, '');
    return url.username && /^\d+$/.test(project) ? `${url.origin}/api/${project}/envelope/` : null;
  } catch {
    return null;
  }
}

/** Only error events for our own project: this must not become a relay for anything else. */
function isOurErrorReport(envelope: string, dsn: string): boolean {
  const lines = envelope.split('\n');
  try {
    if ((JSON.parse(lines[0] ?? '') as { dsn?: unknown }).dsn !== dsn) return false;
    return (JSON.parse(lines[1] ?? '') as { type?: unknown }).type === 'event';
  } catch {
    return false;
  }
}

export async function forwardErrorReport(
  request: Request,
  dsn: string | undefined,
  send: typeof fetch = fetch,
): Promise<Response> {
  const target = dsn ? envelopeUrl(dsn) : null;
  if (!dsn || !target) return answer(404);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return answer(413);
  const body = await request.text();
  if (body.length > MAX_BYTES) return answer(413);
  if (!isOurErrorReport(body, dsn)) return answer(400);
  if (!allowed()) return answer(429);
  try {
    const res = await send(target, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-sentry-envelope' },
      signal: AbortSignal.timeout(5000),
    });
    return answer(res.ok ? 200 : 502);
  } catch {
    return answer(502);
  }
}
