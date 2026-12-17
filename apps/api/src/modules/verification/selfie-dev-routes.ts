/**
 * The mock liveness provider's test page (only with LIVENESS_PROVIDER=mock, which production
 * refuses). A tester stands in for the camera and the vendor's checks and picks the outcome; it is
 * then delivered the way a real provider would: a signed webhook to /webhooks/liveness (sent
 * through the app itself), after which the API fetches the result. No camera, no image.
 *
 *   GET  /dev/liveness/:ref   the page
 *   POST /dev/liveness/:ref   the outcome (an HTML form post)
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { signWebhook } from '../../lib/standard-webhooks.js';
import type { MockLiveness, MockOutcome } from './selfie.js';

const OUTCOMES: Record<MockOutcome, string> = {
  pass: 'A live person who matches the profile photos',
  not_live: 'Not live (a photo of a photo, or a screen)',
  face_mismatch: 'Live, but a different person',
  cancel: 'Cancel',
};

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{font-family:system-ui,sans-serif;max-width:480px;margin:2rem auto;padding:0 1rem;color:#1c1b29}
button{display:block;width:100%;margin:.5rem 0;padding:.8rem;font:inherit;font-weight:700;border-radius:999px;border:1px solid #5b3fd6;background:#fff;color:#5b3fd6}
button.pass{background:#5b3fd6;color:#fff}
.note{background:#fff4d6;padding:.75rem;border-radius:8px}
</style></head><body><main>${body}</main></body></html>`;
}

export const devLivenessRoutes: FastifyPluginAsync<{
  mock: MockLiveness;
  /** The first LIVENESS_WEBHOOK_SECRETS key: the mock signs its webhooks like a provider. */
  key: Buffer;
  now?: () => number;
}> = async (app: FastifyInstance, opts) => {
  const now = opts.now ?? Date.now;
  app.addHook('onSend', async (_req, reply) => {
    reply.header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    );
    reply.header('x-frame-options', 'DENY');
  });
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: 1024 },
    (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  const gone = () => page('Not found', '<h1>This selfie link has expired.</h1>');
  const open = (ref: string) => {
    const s = opts.mock.session(ref);
    return !!s && !s.done && s.expiresAt.getTime() >= now();
  };

  app.get<{ Params: { ref: string } }>('/dev/liveness/:ref', async (req, reply) => {
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
    if (!open(req.params.ref)) return reply.code(404).send(gone());
    const buttons = (Object.keys(OUTCOMES) as MockOutcome[])
      .map(
        (o) =>
          `<button class="${o}" name="outcome" value="${o}" data-testid="liveness-${o}">${OUTCOMES[o]}</button>`,
      )
      .join('\n');
    return page(
      'Selfie check (test)',
      `<h1>Selfie check (test)</h1>
<p class="note">Test page: no camera and no real liveness check. Choose what the check finds.</p>
<form method="post">${buttons}</form>`,
    );
  });

  app.post<{ Params: { ref: string }; Body: Record<string, string> }>(
    '/dev/liveness/:ref',
    async (req, reply) => {
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
      const ref = req.params.ref;
      if (!open(ref)) return reply.code(404).send(gone());
      const outcome = req.body?.outcome as MockOutcome | undefined;
      if (!outcome || !(outcome in OUTCOMES))
        return reply.code(400).send(page('Choose', '<h1>Choose an outcome.</h1>'));
      if (!opts.mock.complete(ref, outcome))
        return reply.code(409).send(page('Already done', '<h1>Already done.</h1>'));
      const payload = JSON.stringify({ providerRef: ref });
      const id = `msg_${randomUUID()}`;
      const timestamp = Math.floor(now() / 1000);
      const res = await app.inject({
        method: 'POST',
        url: '/webhooks/liveness',
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': `v1,${signWebhook(opts.key, id, timestamp, payload)}`,
        },
        payload,
      });
      if (res.statusCode !== 200)
        return reply.code(502).send(page('Error', '<h1>Could not finish. Try again.</h1>'));
      return page('Done', '<h1>Done</h1><p>You can go back to Flatrimony now.</p>');
    },
  );
};
