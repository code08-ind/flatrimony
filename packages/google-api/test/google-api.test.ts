import { decodeJwt, exportPKCS8, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { googleApi } from '../src/index.js';

const API = 'https://example.googleapis.com/thing';
const SCOPE = 'https://www.googleapis.com/auth/example';
class Down extends Error {}
const unavailable = (m: string) => new Down(m);

type Call = { url: string; init: RequestInit };
/** Answers sign-ins with `auth` and everything else with `api`, and records the calls. */
function fake(auth: () => Response, api: () => Response = () => new Response('{}')) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return url.startsWith(API) ? api() : auth();
  }) as unknown as typeof fetch;
  const signIns = () => calls.filter((c) => !c.url.startsWith(API));
  return { calls, signIns, fetchImpl };
}
const token = (t = 'tok', expires_in: unknown = 3600) =>
  Response.json({ access_token: t, expires_in });

describe('googleApi', () => {
  let serviceAccountJson: string;
  beforeAll(async () => {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    serviceAccountJson = JSON.stringify({
      client_email: 'svc@example.test',
      private_key: await exportPKCS8(privateKey),
    });
  });

  it('signs in as the runtime service account and sends its token with the call', async () => {
    const f = fake(() => token());
    const call = googleApi({ scope: SCOPE, unavailable, fetchImpl: f.fetchImpl });
    const res = await call(API, { method: 'POST', headers: { 'x-a': '1' }, body: 'b' });
    expect(res.status).toBe(200);
    expect(f.calls[0]!.url).toContain('metadata.google.internal');
    expect(new URL(f.calls[0]!.url).searchParams.get('scopes')).toBe(SCOPE);
    expect(f.calls[0]!.init.headers).toEqual({ 'Metadata-Flavor': 'Google' });
    expect(f.calls[1]!.init).toMatchObject({
      method: 'POST',
      body: 'b',
      headers: { 'x-a': '1', authorization: 'Bearer tok' },
    });
  });

  it('signs in with a service account key when there is one', async () => {
    const f = fake(() => token());
    const call = googleApi({
      scope: SCOPE,
      serviceAccountJson,
      unavailable,
      fetchImpl: f.fetchImpl,
      now: () => 1_700_000_000_000,
    });
    await call(API, undefined, new AbortController().signal);
    expect(f.calls[0]!.url).toBe('https://oauth2.googleapis.com/token');
    const assertion = new URLSearchParams(f.calls[0]!.init.body as string).get('assertion')!;
    expect(decodeJwt(assertion)).toMatchObject({
      iss: 'svc@example.test',
      aud: 'https://oauth2.googleapis.com/token',
      scope: SCOPE,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
  });

  it('keeps the token until a minute before it ends', async () => {
    let now = 0;
    const f = fake(() => token('tok', 600));
    const call = googleApi({ scope: SCOPE, unavailable, fetchImpl: f.fetchImpl, now: () => now });
    await call(API);
    now = 539_000;
    await call(API);
    expect(f.signIns()).toHaveLength(1);
    now = 541_000;
    await call(API);
    expect(f.signIns()).toHaveLength(2);
  });

  it('signs in again after a 401', async () => {
    const f = fake(
      () => token('tok', 'soon'),
      () => new Response('', { status: 401 }),
    );
    const call = googleApi({ scope: SCOPE, unavailable, fetchImpl: f.fetchImpl });
    expect((await call(API)).status).toBe(401);
    await call(API);
    expect(f.signIns()).toHaveLength(2);
  });

  it('fails as unavailable, without a URL or a body in the message', async () => {
    const failing = (auth: () => Response) =>
      googleApi({ scope: SCOPE, unavailable, fetchImpl: fake(auth).fetchImpl })(API);
    await expect(failing(() => new Response('secret', { status: 403 }))).rejects.toEqual(
      new Down('google auth answered 403'),
    );
    for (const body of ['not json', '{}'])
      await expect(failing(() => new Response(body))).rejects.toEqual(
        new Down('google auth answered without a token'),
      );
    await expect(
      failing(() => {
        throw new TypeError(`fetch failed: ${API}`);
      }),
    ).rejects.toEqual(new Down('google unreachable: TypeError'));
  });
});
