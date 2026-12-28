/**
 * Google Play Billing (T16.8): the Developer API client with a mocked fetch, and the order and
 * verify routes with an in-memory payments repository: only a token Google confirms for this
 * member's own order starts an entitlement, once.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { inMemorySystemRepository } from '../src/modules/system/repository.js';
import {
  googlePlayClient,
  mockPlayClient,
  PlayUnavailable,
  type PlayBillingClient,
  type PlayPurchase,
} from '../src/modules/payments/play-client.js';
import { obfuscatedAccountId } from '../src/modules/payments/play-routes.js';
import type {
  PaymentsRepository,
  PlayOrderRow,
  ProductCode,
  PurchaseRow,
} from '../src/modules/payments/repository.js';

const USER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SKU = 'move_pass_30d';

describe('Google Play Developer API client', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const json = JSON.stringify({
    client_email: 'play@x.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const purchase = {
    productId: SKU,
    orderId: 'GPA.1111-2222-3333-44444',
    purchaseState: 0,
    acknowledgementState: 0,
    quantity: 1,
    obfuscatedExternalAccountId: 'acct',
    obfuscatedExternalProfileId: 'prof',
  };

  it('a pending purchase has no order id; a purchased one must have it', async () => {
    let body: unknown;
    const client = googlePlayClient({
      packageName: 'in.flatrimony.app',
      serviceAccountJson: json,
      fetchImpl: (async (url: string | URL | Request) =>
        String(url).includes('oauth2')
          ? reply({ access_token: 'tok', expires_in: 3600 })
          : reply(body)) as unknown as typeof fetch,
    });
    const noId = { ...purchase, orderId: undefined }; // left out of the JSON
    body = { ...noId, purchaseState: 2 };
    expect(await client.get(SKU, 't')).toMatchObject({ purchaseState: 2, orderId: null });
    body = noId;
    await expect(client.get(SKU, 't')).rejects.toBeInstanceOf(PlayUnavailable);
  });

  it('signs in with the service account, reads the purchase and acknowledges it', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (String(url) === 'https://oauth2.googleapis.com/token')
        return reply({ access_token: 'tok', expires_in: 3600 });
      return String(url).endsWith(':acknowledge') ? reply({}) : reply(purchase);
    }) as unknown as typeof fetch;
    const client = googlePlayClient({
      packageName: 'in.flatrimony.app',
      serviceAccountJson: json,
      fetchImpl,
    });
    expect(await client.get(SKU, 'a token/with+chars')).toEqual({
      productId: SKU,
      orderId: 'GPA.1111-2222-3333-44444',
      purchaseState: 0,
      acknowledgementState: 0,
      quantity: 1,
      obfuscatedAccountId: 'acct',
      obfuscatedProfileId: 'prof',
      purchaseType: null,
    });
    await client.acknowledge(SKU, 'a token/with+chars');
    const [auth, get, ack] = calls;
    const form = new URLSearchParams(String(auth!.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const claims = JSON.parse(
      Buffer.from(form.get('assertion')!.split('.')[1]!, 'base64url').toString(),
    );
    expect(claims).toMatchObject({
      iss: 'play@x.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
    });
    expect(get!.url).toBe(
      'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/in.flatrimony.app/purchases/products/move_pass_30d/tokens/a%20token%2Fwith%2Bchars',
    );
    expect((get!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(ack!.url.endsWith('/tokens/a%20token%2Fwith%2Bchars:acknowledge')).toBe(true);
    expect(ack!.init.method).toBe('POST');
    // The access token is reused.
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
  });

  it('uses the runtime service account without a key', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return String(url).includes('metadata')
        ? reply({ access_token: 'meta', expires_in: 100 })
        : reply(purchase);
    }) as typeof fetch;
    const client = googlePlayClient({ packageName: 'p', fetchImpl });
    await client.get(SKU, 't');
    expect(seen[0]!.url).toContain('metadata.google.internal');
    expect((seen[0]!.init.headers as Record<string, string>)['Metadata-Flavor']).toBe('Google');
    expect((seen[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer meta');
  });

  it('an unknown token is null; Google failing is PlayUnavailable', async () => {
    const answer = (status: number, body: unknown = {}) =>
      googlePlayClient({
        packageName: 'p',
        serviceAccountJson: json,
        fetchImpl: (async (url: string | URL | Request) =>
          String(url).includes('oauth2')
            ? reply({ access_token: 't' })
            : reply(body, status)) as typeof fetch,
      });
    for (const s of [400, 404, 410]) expect(await answer(s).get(SKU, 't')).toBeNull();
    for (const s of [401, 403, 429, 500])
      await expect(answer(s).get(SKU, 't')).rejects.toBeInstanceOf(PlayUnavailable);
    await expect(answer(200, { nothing: 1 }).get(SKU, 't')).rejects.toBeInstanceOf(PlayUnavailable);
    await expect(
      googlePlayClient({
        packageName: 'p',
        serviceAccountJson: json,
        fetchImpl: (async () => {
          throw new TypeError('network');
        }) as typeof fetch,
      }).get(SKU, 't'),
    ).rejects.toBeInstanceOf(PlayUnavailable);
    // Token endpoint failures and a failed acknowledge.
    await expect(
      googlePlayClient({
        packageName: 'p',
        serviceAccountJson: json,
        fetchImpl: (async () => reply({}, 500)) as typeof fetch,
      }).get(SKU, 't'),
    ).rejects.toBeInstanceOf(PlayUnavailable);
    await expect(
      googlePlayClient({
        packageName: 'p',
        serviceAccountJson: json,
        fetchImpl: (async () => reply({ no: 'token' })) as typeof fetch,
      }).get(SKU, 't'),
    ).rejects.toBeInstanceOf(PlayUnavailable);
    await expect(answer(500).acknowledge(SKU, 't')).rejects.toBeInstanceOf(PlayUnavailable);
  });

  it('honours an aborted signal', async () => {
    const ac = new AbortController();
    ac.abort();
    const client = googlePlayClient({
      packageName: 'p',
      serviceAccountJson: json,
      fetchImpl: ((_u: string, init?: RequestInit) =>
        init?.signal?.aborted
          ? Promise.reject(new DOMException('x', 'AbortError'))
          : Promise.resolve(reply({}))) as unknown as typeof fetch,
    });
    await expect(client.get(SKU, 't', ac.signal)).rejects.toBeInstanceOf(PlayUnavailable);
  });

  it('the mock client reads the token it is given', async () => {
    const mock = mockPlayClient();
    expect(await mock.get(SKU, 'nonsense')).toBeNull();
    expect(await mock.get(SKU, 'mock|move_pass_30d|a|p|n1')).toMatchObject({
      productId: 'move_pass_30d',
      orderId: 'GPA.mock-n1',
      purchaseState: 0,
    });
    expect((await mock.get(SKU, 'mock|s|a|p|pending1'))!.purchaseState).toBe(2);
    expect((await mock.get(SKU, 'mock|s|a|p|canceled1'))!.purchaseState).toBe(1);
    await mock.acknowledge(SKU, 't');
  });
});

/** A payments repository in memory: only what the Play routes use. */
function memoryRepo() {
  const purchases = new Map<
    string,
    PurchaseRow & { userId: string; key: string; payment?: string }
  >();
  const entitlements: { userId: string; product: ProductCode; listingId: string | null }[] = [];
  const repo = {
    async byIdempotencyKey(userId: string, key: string) {
      return [...purchases.values()].find((p) => p.userId === userId && p.key === key) ?? null;
    },
    async prepare(_u: string, product: ProductCode, listingId: string | null) {
      if (product === 'listing_boost_7d' && listingId === '00000000-0000-4000-8000-0000000000ff')
        return { status: 'listing' as const };
      if (product === 'listing_boost_7d' && !listingId) return { status: 'listing' as const };
      return { status: 'ok' as const, amountPaise: 9900 };
    },
    async createPurchase(i: {
      userId: string;
      product: ProductCode;
      listingId: string | null;
      amountPaise: number;
      provider: string;
      providerOrderId: string;
      idempotencyKey: string;
    }) {
      const row = {
        id: randomUUID(),
        product: i.product,
        listingId: i.listingId,
        amountPaise: i.amountPaise,
        status: 'created' as const,
        provider: i.provider,
        providerOrderId: i.providerOrderId,
        validFrom: null,
        validUntil: null,
        refundedAt: null,
        createdAt: new Date(),
        userId: i.userId,
        key: i.idempotencyKey,
      };
      purchases.set(row.id, row);
      return row;
    },
    async playOrder(userId: string, orderId: string): Promise<PlayOrderRow | null> {
      const p = [...purchases.values()].find(
        (x) =>
          x.userId === userId &&
          (x.providerOrderId === orderId || x.id === orderId) &&
          x.provider === 'play_billing',
      );
      return p
        ? {
            id: p.id,
            providerOrderId: p.providerOrderId,
            product: p.product,
            listingId: p.listingId,
            amountPaise: p.amountPaise,
            status: p.status,
            providerPaymentId: p.payment ?? null,
          }
        : null;
    },
    async paymentIdTaken(paymentId: string, except: string) {
      return [...purchases.values()].some((p) => p.payment === paymentId && p.id !== except);
    },
    async applyPayment(p: { orderId: string; paymentId: string; amountPaise: number }) {
      const row = [...purchases.values()].find((x) => x.providerOrderId === p.orderId);
      if (!row || row.status !== 'created') return 'ignored' as const;
      row.status = 'paid';
      row.payment = p.paymentId;
      entitlements.push({ userId: row.userId, product: row.product, listingId: row.listingId });
      return 'paid' as const;
    },
    events: [] as string[],
    async recordEvent(_p: string, id: string) {
      repo.events.push(id);
      return true;
    },
    async markProcessed() {},
  };
  return {
    repo: repo as unknown as PaymentsRepository,
    purchases,
    entitlements,
    events: repo.events,
  };
}

describe('Play Billing routes', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function setup(
    client?: Partial<PlayBillingClient> & { purchase?: Partial<PlayPurchase> | null },
  ) {
    const m = memoryRepo();
    const logs: string[] = [];
    const acked: string[] = [];
    // The Play side as Google would report it for the purchase under test.
    const state: { purchase: Partial<PlayPurchase> | null; down?: boolean } = {
      purchase: client?.purchase ?? {},
    };
    const fake: PlayBillingClient = {
      name: 'google',
      async get(sku) {
        if (state.down) throw new PlayUnavailable('down');
        if (state.purchase === null) return null;
        return {
          productId: sku,
          orderId: 'GPA.1111-2222-3333-44444',
          purchaseState: 0,
          acknowledgementState: 0,
          quantity: 1,
          obfuscatedAccountId: null,
          obfuscatedProfileId: null,
          purchaseType: null,
          ...state.purchase,
        };
      },
      async acknowledge(_s, token) {
        if (client?.acknowledge) return client.acknowledge(_s, token);
        acked.push(token);
      },
    };
    app = await buildApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      jwtVerifier: async (token) => {
        if (token === 'a.b.c') return { id: USER, appRole: 'user' };
        if (token === 'd.e.f') return { id: OTHER, appRole: 'user' };
        throw new Error('bad token');
      },
      systemRepo: inMemorySystemRepository({
        reference: { areas: [], habitTags: [], scenarioQuestions: [], products: [] },
      }),
      paymentsRepo: m.repo,
      playBillingClient: fake,
      logStream: { write: (line) => void logs.push(line) },
    });
    const call = (
      url: string,
      payload: object,
      opts: { token?: string; key?: string | null } = {},
    ) =>
      app!.inject({
        method: 'POST',
        url,
        headers: {
          authorization: `Bearer ${opts.token ?? 'a.b.c'}`,
          ...(opts.key === null ? {} : { 'idempotency-key': opts.key ?? randomUUID() }),
        },
        payload,
      });
    const order = async (body: object = { product: 'move_pass_30d' }) => {
      const res = await call('/v1/payments/play/orders', body);
      return { res, body: res.json() as Record<string, string> };
    };
    /** Google reports the purchase as made with this order's ids, for this member. */
    const bought = (o: Record<string, string>, who = USER, extra: Partial<PlayPurchase> = {}) => {
      state.purchase = {
        obfuscatedAccountId: obfuscatedAccountId(who),
        obfuscatedProfileId: o.purchaseId!,
        ...extra,
      };
    };
    const verify = (o: Record<string, string>, token = 'secret-token-value', who = 'a.b.c') =>
      call(
        '/v1/payments/play/verify',
        { orderId: o.orderId, purchaseToken: token },
        { token: who },
      );
    return { m, state, order, bought, verify, call, logs, acked };
  }

  it('makes an order with the Play product id and opaque ids; a retry gets the same one', async () => {
    const { order, call } = await setup();
    const key = randomUUID();
    const first = await call('/v1/payments/play/orders', { product: 'move_pass_30d' }, { key });
    expect(first.statusCode).toBe(201);
    const o = first.json();
    expect(o).toMatchObject({
      provider: 'google',
      sku: 'move_pass_30d',
      obfuscatedAccountId: obfuscatedAccountId(USER),
      obfuscatedProfileId: o.purchaseId,
    });
    expect(o.obfuscatedAccountId).toMatch(/^[0-9a-f]{64}$/);
    expect(o.obfuscatedAccountId).not.toContain(USER);
    const again = await call('/v1/payments/play/orders', { product: 'move_pass_30d' }, { key });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(o);
    expect((await order()).res.statusCode).toBe(201);
  });

  it('refuses a missing key, a boost without a live listing, and an unknown order', async () => {
    const { call, verify } = await setup();
    const noKey = await call(
      '/v1/payments/play/orders',
      { product: 'move_pass_30d' },
      { key: null },
    );
    expect(noKey.statusCode).toBe(422);
    const boost = await call('/v1/payments/play/orders', {
      product: 'listing_boost_7d',
      listingId: '00000000-0000-4000-8000-0000000000ff',
    });
    expect(boost.statusCode).toBe(422);
    expect((await verify({ orderId: 'play_nope' })).statusCode).toBe(404);
    const unauth = await app!.inject({
      method: 'POST',
      url: '/v1/payments/play/verify',
      payload: {},
    });
    expect(unauth.statusCode).toBe(401);
  });

  it('the purchase id (the Play profile id) finds the order too, for a purchase recovered later', async () => {
    const { order, bought, call, m } = await setup();
    const { body } = await order();
    bought(body);
    const res = await call('/v1/payments/play/verify', {
      orderId: body.purchaseId,
      purchaseToken: 't',
    });
    expect(res.json().status).toBe('paid');
    expect(m.entitlements).toHaveLength(1);
  });

  it('a boost keeps the listing from our own order', async () => {
    const { order, bought, verify, m } = await setup();
    const listingId = '00000000-0000-4000-8000-0000000000aa';
    const { body } = await order({ product: 'listing_boost_7d', listingId });
    expect(body.sku).toBe('listing_boost_7d');
    bought(body);
    expect((await verify(body)).statusCode).toBe(200);
    expect(m.entitlements).toEqual([{ userId: USER, product: 'listing_boost_7d', listingId }]);
  });

  it('starts the entitlement once Google confirms, acknowledges, and logs no token', async () => {
    const { order, bought, verify, m, acked, logs } = await setup();
    const { body } = await order();
    bought(body);
    const res = await verify(body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'paid', purchaseId: body.purchaseId });
    expect(m.entitlements).toEqual([{ userId: USER, product: 'move_pass_30d', listingId: null }]);
    expect(acked).toEqual(['secret-token-value']);
    expect(m.events).toEqual(['play:GPA.1111-2222-3333-44444']);
    expect(logs.join('\n')).not.toContain('secret-token-value');
  });

  it('a retry of the same purchase is paid again without a second entitlement', async () => {
    const { order, bought, verify, m } = await setup();
    const { body } = await order();
    bought(body);
    await verify(body);
    const again = await verify(body);
    expect(again.statusCode).toBe(200);
    expect(again.json().status).toBe('paid');
    expect(m.entitlements).toHaveLength(1);
  });

  it('replay: one Google order cannot pay a second purchase, nor another member', async () => {
    const { order, bought, verify, m, state } = await setup();
    const one = (await order()).body;
    bought(one);
    expect((await verify(one)).statusCode).toBe(200);
    // The same Google purchase presented for a new order.
    const two = (await order()).body;
    bought(two);
    const replay = await verify(two);
    expect(replay.statusCode).toBe(422);
    expect(replay.json().code).toBe('payment.purchase_invalid');
    // A paid order cannot be settled with a different Google purchase.
    state.purchase = { ...state.purchase, orderId: 'GPA.9999-9999-9999-99999' };
    expect((await verify(one)).statusCode).toBe(422);
    // Someone else cannot use this member's order.
    const stolen = await verify(one, 'x', 'd.e.f');
    expect(stolen.statusCode).toBe(404);
    expect(m.entitlements).toHaveLength(1);
  });

  it("rejects a purchase that is not this member's, this order's or this product", async () => {
    const { order, bought, verify, m, state } = await setup();
    const { body } = await order();
    bought(body, OTHER);
    expect((await verify(body)).statusCode).toBe(422);
    state.purchase = {
      obfuscatedAccountId: obfuscatedAccountId(USER),
      obfuscatedProfileId: randomUUID(),
    };
    expect((await verify(body)).statusCode).toBe(422);
    state.purchase = { obfuscatedAccountId: obfuscatedAccountId(USER) };
    expect((await verify(body)).statusCode).toBe(422);
    bought(body, USER, { productId: 'listing_boost_7d' });
    expect((await verify(body)).statusCode).toBe(422);
    bought(body, USER, { purchaseState: 1 });
    expect((await verify(body)).statusCode).toBe(422);
    bought(body, USER, { purchaseType: 2 });
    expect((await verify(body)).statusCode).toBe(422);
    bought(body, USER, { quantity: 2 });
    expect((await verify(body)).statusCode).toBe(422);
    state.purchase = null;
    expect((await verify(body)).statusCode).toBe(422);
    expect(m.entitlements).toEqual([]);
  });

  it('a pending payment waits and grants nothing yet', async () => {
    const { order, bought, verify, m, acked } = await setup();
    const { body } = await order();
    bought(body, USER, { purchaseState: 2, orderId: null }); // Google has no order id yet
    const res = await verify(body);
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('pending');
    expect(m.entitlements).toEqual([]);
    expect(acked).toEqual([]);
  });

  it('answers 502 when Google is down, and still grants when only the acknowledge fails', async () => {
    const down = await setup();
    const o1 = (await down.order()).body;
    down.bought(o1);
    down.state.down = true;
    expect((await down.verify(o1)).statusCode).toBe(502);
    expect(down.m.entitlements).toEqual([]);
    await app!.close();

    const { order, bought, verify, m } = await setup({
      acknowledge: async () => {
        throw new PlayUnavailable('ack');
      },
    });
    const o2 = (await order()).body;
    bought(o2);
    expect((await verify(o2)).statusCode).toBe(200);
    expect(m.entitlements).toHaveLength(1);
  });

  it('is not on sale when the provider is none', async () => {
    app = await buildApp({
      env: loadEnv({ NODE_ENV: 'test', PLAY_BILLING_PROVIDER: 'none' }),
      jwtVerifier: async () => ({ id: USER, appRole: 'user' }),
      systemRepo: inMemorySystemRepository({
        reference: { areas: [], habitTags: [], scenarioQuestions: [], products: [] },
      }),
      paymentsRepo: memoryRepo().repo,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/payments/play/orders',
      headers: { authorization: 'Bearer a.b.c', 'idempotency-key': randomUUID() },
      payload: { product: 'move_pass_30d' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('works with the mock client end to end (no Google)', async () => {
    const m = memoryRepo();
    app = await buildApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      jwtVerifier: async () => ({ id: USER, appRole: 'user' }),
      systemRepo: inMemorySystemRepository({
        reference: { areas: [], habitTags: [], scenarioQuestions: [], products: [] },
      }),
      paymentsRepo: m.repo,
    });
    const headers = { authorization: 'Bearer a.b.c' };
    const o = (
      await app.inject({
        method: 'POST',
        url: '/v1/payments/play/orders',
        headers: { ...headers, 'idempotency-key': randomUUID() },
        payload: { product: 'move_pass_30d' },
      })
    ).json();
    expect(o.provider).toBe('mock');
    const token = ['mock', o.sku, o.obfuscatedAccountId, o.obfuscatedProfileId, 'n1'].join('|');
    const res = await app.inject({
      method: 'POST',
      url: '/v1/payments/play/verify',
      headers,
      payload: { orderId: o.orderId, purchaseToken: token },
    });
    expect(res.json().status).toBe('paid');
    expect(m.entitlements).toHaveLength(1);
  });
});

describe('Play Billing env', () => {
  it('refuses the mock outside local; google needs the package name', () => {
    expect(loadEnv({ NODE_ENV: 'test' }).PLAY_BILLING_PROVIDER).toBeUndefined();
    expect(() => loadEnv({ NODE_ENV: 'test', PLAY_BILLING_PROVIDER: 'google' })).toThrow(
      /GOOGLE_PLAY_PACKAGE_NAME/,
    );
    expect(
      loadEnv({
        NODE_ENV: 'test',
        PLAY_BILLING_PROVIDER: 'google',
        GOOGLE_PLAY_PACKAGE_NAME: 'in.flatrimony.app',
      }).PLAY_SKU_MOVE_PASS_30D,
    ).toBe('move_pass_30d');
    expect(() =>
      loadEnv({ NODE_ENV: 'test', GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: '{"nope":1}' }),
    ).toThrow(/GOOGLE_PLAY_SERVICE_ACCOUNT_JSON/);
    expect(() => loadEnv({ NODE_ENV: 'test', GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'x' })).toThrow();
    const staging = {
      APP_ENV: 'staging',
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://x',
      SUPABASE_JWT_ISSUER: 'https://x.supabase.co/auth/v1',
      SUPABASE_JWKS_URL: 'https://x.supabase.co/auth/v1/.well-known/jwks.json',
      HASH_PEPPER: 'p'.repeat(40),
      SEND_EMAIL_HOOK_SECRETS: `v1,whsec_${Buffer.alloc(32).toString('base64')}`,
      CORS_ALLOWED_ORIGINS: 'https://app.example.com',
      FIELD_ENCRYPTION_KEY: `v1:${Buffer.alloc(32, 1).toString('base64')}`,
      PUBLIC_API_URL: 'https://api.example.com',
      WEB_APP_URL: 'https://app.example.com',
      DIGILOCKER_WEBHOOK_SECRETS: `v1,whsec_${Buffer.alloc(32).toString('base64')}`,
      SUPABASE_URL: 'https://x.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'k'.repeat(40),
    };
    expect(() => loadEnv({ ...staging, PLAY_BILLING_PROVIDER: 'mock' })).toThrow(
      /PLAY_BILLING_PROVIDER=mock is not allowed outside local/,
    );
    expect(loadEnv(staging).PLAY_BILLING_PROVIDER).toBeUndefined();
  });
});
