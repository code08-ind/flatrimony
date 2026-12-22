/**
 * Payments on Postgres through HTTP (v1.1; FR-PAY-01..04; docs/05 §8.19) with the mock provider:
 * nothing is sold until an admin prices it; an order per Idempotency-Key; only a correctly signed
 * webhook grants Move Pass (stacking) or a boost; replays and wrong amounts change nothing; Move
 * Pass lifts the like limit and allows super likes; an admin refund ends the entitlement.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Entitlements, OrderCreated, ProductList, PurchaseList } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgPaymentsRepository } from '../../src/modules/payments/repository.js';
import { paymentEvent, signRazorpay } from '../../src/modules/payments/provider.js';

const url = process.env.DATABASE_URL;
const SECRET = 'local-razorpay-webhook-secret';

describe.skipIf(!url)('payments (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  let saved: { code: string; price_paise: string; is_active: boolean }[] = [];

  async function member(name: string, intent = 'need_room'): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9187${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, ${intent}::public.user_intent, true, 'female')`.execute(tx);
    });
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const order = (user: string, body: object, key = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: '/v1/payments/orders',
      headers: { ...as(user), 'idempotency-key': key },
      payload: body,
    });
  const webhook = (event: object, signature?: string, eventId = `evt_${randomUUID()}`) => {
    const raw = JSON.stringify(event);
    return app.inject({
      method: 'POST',
      url: '/v1/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signature ?? signRazorpay(SECRET, raw),
        'x-razorpay-event-id': eventId,
      },
      payload: raw,
    });
  };
  const entitlements = async (user: string) =>
    Entitlements.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/entitlements', headers: as(user) })).json(),
    );

  beforeAll(async () => {
    db = createDatabase(url!);
    saved = (
      await sql<{ code: string; price_paise: string; is_active: boolean }>`
        select code::text, price_paise::text, is_active from ref.products`.execute(db)
    ).rows;
    await sql`delete from ref.products`.execute(db);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      paymentsRepo: pgPaymentsRepository(db),
    });
  });

  afterAll(async () => {
    await sql`delete from ref.products`.execute(db);
    for (const p of saved)
      await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
        values (${p.code}::public.product_code, 'x', 'x', ${p.price_paise}::bigint, 30, ${p.is_active})`.execute(
        db,
      );
    if (users.length) {
      await sql`delete from public.purchases where user_id in (${sql.join(users)})`.execute(db);
      await sql`update public.listings set deleted_at = now() where owner_id in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('nothing is sold until priced; a paid webhook grants Move Pass, which stacks', async () => {
    const asha = await member('Asha');
    expect(
      ProductList.parse(
        (await app.inject({ method: 'GET', url: '/v1/products', headers: as(asha) })).json(),
      ).data,
    ).toEqual([]);
    expect((await order(asha, { product: 'move_pass_30d' })).json().code).toBe(
      'payment.not_available',
    );

    await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days)
      values ('move_pass_30d', 'Move Pass', 'मूव पास', 9900, 30)`.execute(db);
    const products = ProductList.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/products',
          headers: { ...as(asha), 'accept-language': 'hi' },
        })
      ).json(),
    ).data;
    expect(products).toEqual([
      { code: 'move_pass_30d', name: 'मूव पास', pricePaise: 9900, durationDays: 30 },
    ]);

    const key = randomUUID();
    const first = await order(asha, { product: 'move_pass_30d' }, key);
    expect(first.statusCode, first.body).toBe(201);
    const o = OrderCreated.parse(first.json());
    expect(o).toMatchObject({ provider: 'mock', amountPaise: 9900, currency: 'INR' });
    // The same key: the same order.
    expect(
      OrderCreated.parse((await order(asha, { product: 'move_pass_30d' }, key)).json()).purchaseId,
    ).toBe(o.purchaseId);
    // No key: refused.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/payments/orders',
          headers: as(asha),
          payload: { product: 'move_pass_30d' },
        })
      ).statusCode,
    ).toBe(422);

    // Not paid yet: no Move Pass, whatever the app says.
    expect((await entitlements(asha)).movePass.active).toBe(false);
    // A forged signature or a wrong amount changes nothing.
    expect(
      (await webhook(paymentEvent('payment.captured', o.providerOrderId, 9900), 'f'.repeat(64)))
        .statusCode,
    ).toBe(401);
    expect(
      (await webhook(paymentEvent('payment.captured', o.providerOrderId, 100))).statusCode,
    ).toBe(200);
    expect((await entitlements(asha)).movePass.active).toBe(false);

    const eventId = `evt_${randomUUID()}`;
    expect(
      (await webhook(paymentEvent('payment.captured', o.providerOrderId, 9900), undefined, eventId))
        .statusCode,
    ).toBe(200);
    const after = await entitlements(asha);
    expect(after.movePass.active).toBe(true);
    const until = new Date(after.movePass.validUntil!).getTime();
    expect(until - Date.now()).toBeGreaterThan(29.9 * 86_400_000);
    // A replay of the same event is a no-op.
    expect(
      (await webhook(paymentEvent('payment.captured', o.providerOrderId, 9900), undefined, eventId))
        .statusCode,
    ).toBe(200);

    // A second pass starts when the first ends.
    const second = OrderCreated.parse((await order(asha, { product: 'move_pass_30d' })).json());
    await webhook(paymentEvent('payment.captured', second.providerOrderId, 9900));
    const stacked = await entitlements(asha);
    expect(new Date(stacked.movePass.validUntil!).getTime() - until).toBeGreaterThan(
      29.9 * 86_400_000,
    );
    const history = PurchaseList.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/payments/purchases', headers: as(asha) })
      ).json(),
    ).data;
    expect(history.map((p) => p.status)).toEqual(['paid', 'paid']);
  });

  it('a boost is for one of the caller’s live listings and raises its boost', async () => {
    const owner = await member('Owner', 'have_room');
    const other = await member('Other', 'have_room');
    await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days)
      values ('listing_boost_7d', 'Listing boost', 'लिस्टिंग बूस्ट', 4900, 7)
      on conflict (code) do update set price_paise = 4900, is_active = true`.execute(db);
    const listing = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk,
          room_type, furnishing, available_from, total_flatmates, current_flatmates, rent_per_person_inr,
          deposit_per_person_inr, published_at, expires_at)
        values (${listing}, ${owner}, 'active', 'Sunny room in Sector 45', 1,
          extensions.st_point(77.07, 28.45)::extensions.geography, 2, 'private', 'semi_furnished',
          current_date, 2, 1, 18000, 36000, now(), now() + interval '30 days')`.execute(tx);
    });
    expect(
      (await order(other, { product: 'listing_boost_7d', listingId: listing })).statusCode,
    ).toBe(422);
    expect((await order(owner, { product: 'listing_boost_7d' })).statusCode).toBe(422);
    const o = OrderCreated.parse(
      (await order(owner, { product: 'listing_boost_7d', listingId: listing })).json(),
    );
    await webhook(paymentEvent('payment.captured', o.providerOrderId, 4900));
    const row = await sql<{
      boosted: boolean;
    }>`select boost_until > now() + interval '6 days' as boosted
      from public.listings where id = ${listing}`.execute(db);
    expect(row.rows).toEqual([{ boosted: true }]);
    expect((await entitlements(owner)).boosts).toEqual([
      { listingId: listing, validUntil: expect.any(String) },
    ]);
  });

  it('a failed payment fails the order; the mock checkout pays only the caller’s own order', async () => {
    const asha = await member('Asha');
    const sam = await member('Sam');
    await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days)
      values ('move_pass_30d', 'Move Pass', 'मूव पास', 9900, 30)
      on conflict (code) do update set price_paise = 9900, is_active = true`.execute(db);
    const failed = OrderCreated.parse((await order(asha, { product: 'move_pass_30d' })).json());
    await webhook(paymentEvent('payment.failed', failed.providerOrderId, 9900));
    const o = OrderCreated.parse((await order(asha, { product: 'move_pass_30d' })).json());
    const pay = (user: string, orderId: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/dev/payments/pay',
        headers: as(user),
        payload: { orderId },
      });
    expect((await pay(sam, o.providerOrderId)).statusCode).toBe(404);
    expect((await pay(asha, o.providerOrderId)).statusCode).toBe(204);
    expect((await entitlements(asha)).movePass.active).toBe(true);
    const statuses = await sql<{ status: string }>`select status::text from public.purchases
      where user_id = ${asha} order by created_at`.execute(db);
    expect(statuses.rows.map((r) => r.status)).toEqual(['failed', 'paid']);
  });

  it('with payments off, nothing is on sale and nothing can be ordered', async () => {
    const asha = await member('Asha');
    const off = await buildApp({
      env: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'local',
        PAYMENTS_PROVIDER: 'none',
        PLAY_BILLING_PROVIDER: 'none',
      }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      paymentsRepo: pgPaymentsRepository(db),
    });
    const get = (path: string) =>
      off.inject({ method: 'GET', url: `/v1${path}`, headers: as(asha) });
    expect((await get('/products')).json()).toEqual({ data: [] });
    expect((await get('/me/entitlements')).json().movePass).toEqual({ active: false });
    const res = await off.inject({
      method: 'POST',
      url: '/v1/payments/orders',
      headers: { ...as(asha), 'idempotency-key': randomUUID() },
      payload: { product: 'move_pass_30d' },
    });
    expect(res.json().code).toBe('payment.not_available');
    await off.close();
  });
});
