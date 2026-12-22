/**
 * Where DigiLocker sends the member after consent (Message Central's `redirection_url`). A static
 * page: nothing from the query string is read or shown, and nothing is decided here; the app asks
 * for the result itself (GET /v1/verifications/:id).
 */
import type { FastifyPluginAsync } from 'fastify';

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Flatrimony</title>
<style>body{font-family:system-ui,sans-serif;max-width:480px;margin:3rem auto;padding:0 1rem;color:#1c1b29}</style>
</head><body><main><h1>Back to Flatrimony</h1><p>You can close this page and go back to the app. It will show your result in a moment.</p></main></body></html>`;

export const digilockerReturnRoutes: FastifyPluginAsync = async (app) => {
  app.get('/digilocker/return', { config: { rateLimit: false } }, async (_req, reply) =>
    reply
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'no-referrer')
      .type('text/html; charset=utf-8')
      .send(HTML),
  );
};
