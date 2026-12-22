/**
 * The payments repository paths added for real Razorpay (T16.7) on Postgres: a capture after a
 * failed attempt pays; `order.paid` after `payment.captured` is a repeat; a wrong amount changes
 * nothing; a refund processed at the provider ends a paid Move Pass or boost (full only), once.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/lib/db.js';
import {
  pgPaymentsRepository,
  type PaymentsRepository,
} from '../../src/modules/payments/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('razorpay repository paths (Postgres)', () => {
  let db: Database;
  let repo: PaymentsRepository;
  const users: string[] = [];
  let saved: { code: string; price_paise: string; is_active: boolean }[] = [];

  async function member(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9187${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, 'Asha', 'have_room'::public.user_intent, true, 'female')`.execute(tx);
    });
    return id;
  }

  /** A waiting order for the product, priced as given. */
  async function waiting(
    user: string,
    product: 'move_pass_30d' | 'listing_boost_7d',
    listingId: string | null = null,
  ) {
    const orderId = `order_${randomUUID().replace(/-/g, '')}`;
    const p = await repo.createPurchase({
      userId: user,
      product,
      listingId,
      amountPaise: product === 'move_pass_30d' ? 9900 : 4900,
      provider: 'razorpay',
      providerOrderId: orderId,
      idempotencyKey: randomUUID(),
    });
    return { id: p.id, orderId, amountPaise: p.amountPaise };
  }
  const pay = (o: { orderId: string; amountPaise: number }, paymentId: string, captured = true) =>
    repo.applyPayment({
      orderId: o.orderId,
      paymentId,
      amountPaise: o.amountPaise,
      captured,
    });
  const status = async (id: string) =>
    (
      await sql<{
        status: string;
        refund_reason: string | null;
        refunded_by: string | null;
      }>`select status::text, refund_reason, refunded_by::text from public.purchases where id = ${id}`.execute(
        db,
      )
    ).rows[0]!;

  beforeAll(async () => {
    db = createDatabase(url!);
    repo = pgPaymentsRepository(db);
    saved = (
      await sql<{ code: string; price_paise: string; is_active: boolean }>`
        select code::text, price_paise::text, is_active from ref.products`.execute(db)
    ).rows;
    await sql`delete from ref.products`.execute(db);
    await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days) values
      ('move_pass_30d', 'Move Pass', 'मूव पास', 9900, 30),
      ('listing_boost_7d', 'Listing boost', 'लिस्टिंग बूस्ट', 4900, 7)`.execute(db);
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
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await db?.destroy();
  });

  it('a capture after a failed attempt pays; order.paid after payment.captured is a repeat', async () => {
    const o = await waiting(await member(), 'move_pass_30d');
    expect(await pay(o, 'pay_a', false)).toBe('failed');
    expect((await status(o.id)).status).toBe('failed');
    expect(await pay(o, 'pay_b')).toBe('paid');
    expect((await status(o.id)).status).toBe('paid');
    expect(await pay(o, 'pay_b')).toBe('duplicate');
    // A late failure never undoes a paid order.
    expect(await pay(o, 'pay_c', false)).toBe('duplicate');
    expect((await status(o.id)).status).toBe('paid');
    expect(await pay({ orderId: 'order_unknown', amountPaise: 1 }, 'pay_x')).toBe('ignored');
  });

  it('a capture of the wrong amount changes nothing', async () => {
    const o = await waiting(await member(), 'move_pass_30d');
    expect(await pay({ ...o, amountPaise: 100 }, 'pay_w')).toBe('amount_mismatch');
    expect((await status(o.id)).status).toBe('created');
    // The route also drops non-INR captures before they reach the repository (see the unit test).
  });

  it('a full refund at the provider ends a paid Move Pass, once; a partial one changes nothing', async () => {
    const user = await member();
    const o = await waiting(user, 'move_pass_30d');
    await pay(o, 'pay_full');
    expect(await repo.hasMovePass(user)).toBe(true);
    expect(await repo.applyProviderRefund({ paymentId: 'pay_full', amountPaise: 5000 })).toBe(
      'partial',
    );
    expect((await status(o.id)).status).toBe('paid');
    expect(await repo.applyProviderRefund({ paymentId: 'pay_full', amountPaise: 9900 })).toBe(
      'refunded',
    );
    expect(await status(o.id)).toEqual({
      status: 'refunded',
      refund_reason: 'Refunded at the payment provider',
      refunded_by: null,
    });
    expect(await repo.hasMovePass(user)).toBe(false);
    // Its own webhook again, or an admin refund first: nothing more happens.
    expect(await repo.applyProviderRefund({ paymentId: 'pay_full', amountPaise: 9900 })).toBe(
      'ignored',
    );
    expect(await repo.applyProviderRefund({ paymentId: 'pay_nobody', amountPaise: 9900 })).toBe(
      'ignored',
    );
  });

  it('an admin refund followed by its webhook is not processed twice', async () => {
    const o = await waiting(await member(), 'move_pass_30d');
    await pay(o, 'pay_admin');
    await sql`update public.purchases set status = 'refunded', refunded_at = now(),
      refund_reason = 'Charged twice' where id = ${o.id}`.execute(db);
    expect(await repo.applyProviderRefund({ paymentId: 'pay_admin', amountPaise: 9900 })).toBe(
      'ignored',
    );
    expect((await status(o.id)).refund_reason).toBe('Charged twice');
  });

  it('a full refund of a boost recomputes the listing’s boost_until', async () => {
    const owner = await member();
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
    const first = await waiting(owner, 'listing_boost_7d', listing);
    const second = await waiting(owner, 'listing_boost_7d', listing);
    await pay(first, 'pay_b1');
    await pay(second, 'pay_b2');
    const boost = async () =>
      (
        await sql<{
          days: number | null;
        }>`select extract(epoch from boost_until - now()) / 86400 as days from public.listings where id = ${listing}`.execute(
          db,
        )
      ).rows[0]!.days;
    expect(Number(await boost())).toBeGreaterThan(13.9); // two boosts stack to 14 days
    expect(await repo.applyProviderRefund({ paymentId: 'pay_b2', amountPaise: 4900 })).toBe(
      'refunded',
    );
    const left = Number(await boost());
    expect(left).toBeGreaterThan(6.9);
    expect(left).toBeLessThan(7.1);
    expect(await repo.applyProviderRefund({ paymentId: 'pay_b1', amountPaise: 4900 })).toBe(
      'refunded',
    );
    expect(await boost()).toBeNull();
  });

  it('two passes paid at once run one after the other; refunding the first moves the second up', async () => {
    const user = await member();
    const one = await waiting(user, 'move_pass_30d');
    const two = await waiting(user, 'move_pass_30d');
    expect(await Promise.all([pay(one, `pay_${one.id}`), pay(two, `pay_${two.id}`)])).toEqual([
      'paid',
      'paid',
    ]);
    const passes = async () =>
      (
        await sql<{ provider_payment_id: string; until: number }>`
          select provider_payment_id, round(extract(epoch from valid_until - now()) / 86400)::int as until
            from public.purchases where user_id = ${user} and status = 'paid' order by valid_until`.execute(
          db,
        )
      ).rows;
    const [first, second] = await passes();
    expect(second!.until).toBe(first!.until * 2);
    expect(
      await repo.applyProviderRefund({
        paymentId: first!.provider_payment_id,
        amountPaise: 9900,
      }),
    ).toBe('refunded');
    expect(await passes()).toEqual([{ ...second!, until: first!.until }]);

    // Another payment for an order already paid is money to give back, not a repeat.
    const paid = second!.provider_payment_id === `pay_${one.id}` ? one : two;
    expect(await pay(paid, 'pay_again')).toBe('second_payment');
  });
});
