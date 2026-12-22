/**
 * Payments in Postgres (v1.1; FR-PAY-01..04; docs/05 §8.19; docs/04 §15.37).
 *
 *   * Products: priced and active rows of ref.products (prices are the founder's, set in admin).
 *   * Orders: one purchase per Idempotency-Key (`created`), with the provider's order id. A boost
 *     is for the caller's own live listing.
 *   * Webhooks: each provider event is stored once (event id); a captured payment for a `created`
 *     purchase with the same amount makes it `paid`, valid for the product's days from now, or from
 *     the end of the same entitlement still running (they stack). A boost raises the listing's
 *     `boost_until`. Nothing else ever grants an entitlement.
 *   * Entitlements: paid purchases still valid.
 */
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export type ProductCode = 'move_pass_30d' | 'listing_boost_7d';

export interface ProductRow {
  code: ProductCode;
  name: string;
  pricePaise: number;
  durationDays: number;
}

export interface PurchaseRow {
  id: string;
  product: ProductCode;
  listingId: string | null;
  amountPaise: number;
  status: 'created' | 'paid' | 'failed' | 'refunded';
  provider: string;
  providerOrderId: string;
  validFrom: Date | null;
  validUntil: Date | null;
  refundedAt: Date | null;
  createdAt: Date;
}

export interface EntitlementsRow {
  movePassUntil: Date | null;
  boosts: { listingId: string; validUntil: Date }[];
}

export interface PaymentsRepository {
  products(locale: 'en' | 'hi'): Promise<ProductRow[]>;
  /** The purchase already made with this key by this user, if any. */
  byIdempotencyKey(userId: string, key: string): Promise<PurchaseRow | null>;
  /** Checks before an order: the product is sold, and a boost's listing is the caller's and live. */
  prepare(
    userId: string,
    product: ProductCode,
    listingId: string | null,
  ): Promise<
    { status: 'ok'; amountPaise: number } | { status: 'not_available' } | { status: 'listing' }
  >;
  createPurchase(input: {
    userId: string;
    product: ProductCode;
    listingId: string | null;
    amountPaise: number;
    provider: string;
    providerOrderId: string;
    idempotencyKey: string;
  }): Promise<PurchaseRow>;
  purchases(userId: string): Promise<PurchaseRow[]>;
  entitlements(userId: string): Promise<EntitlementsRow>;
  hasMovePass(userId: string): Promise<boolean>;
  /** Stores a webhook event once; false when it was already processed. */
  recordEvent(provider: string, eventId: string, type: string, payload: unknown): Promise<boolean>;
  markProcessed(eventId: string): Promise<void>;
  /** A captured or failed payment for an order (from a verified webhook only). */
  applyPayment(p: {
    orderId: string;
    paymentId: string;
    amountPaise: number;
    captured: boolean;
  }): Promise<'paid' | 'failed' | 'ignored' | 'amount_mismatch' | 'duplicate' | 'second_payment'>;
  /**
   * A refund processed by the provider outside the app (Razorpay dashboard): a full refund of a
   * paid purchase ends it, as the admin refund does; already refunded (an admin refund and its
   * webhook) or not ours is `ignored`; a refund of less than the amount is `partial` (not applied).
   */
  applyProviderRefund(r: {
    paymentId: string;
    amountPaise: number;
  }): Promise<'refunded' | 'partial' | 'ignored'>;
  /** For a mock checkout: the order's amount, if it is the caller's and still waiting. */
  pendingOrder(userId: string, orderId: string): Promise<{ amountPaise: number } | null>;
  /** A Play Billing order of this user, by our order id or purchase id (T16.8). */
  playOrder(userId: string, orderId: string): Promise<PlayOrderRow | null>;
  /** Whether a provider payment id (Google's order id) is already on another purchase. */
  paymentIdTaken(paymentId: string, exceptPurchaseId: string): Promise<boolean>;
}

export interface PlayOrderRow {
  id: string;
  providerOrderId: string;
  product: ProductCode;
  listingId: string | null;
  amountPaise: number;
  status: PurchaseRow['status'];
  providerPaymentId: string | null;
}

type PurchaseRecord = {
  id: string;
  product: ProductCode;
  listing_id: string | null;
  amount_paise: string | number;
  status: PurchaseRow['status'];
  provider: string;
  provider_order_id: string;
  valid_from: Date | string | null;
  valid_until: Date | string | null;
  refunded_at: Date | string | null;
  created_at: Date | string;
};

const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const toPurchase = (r: PurchaseRecord): PurchaseRow => ({
  id: r.id,
  product: r.product,
  listingId: r.listing_id,
  amountPaise: Number(r.amount_paise),
  status: r.status,
  provider: r.provider,
  providerOrderId: r.provider_order_id,
  validFrom: r.valid_from === null ? null : date(r.valid_from),
  validUntil: r.valid_until === null ? null : date(r.valid_until),
  refundedAt: r.refunded_at === null ? null : date(r.refunded_at),
  createdAt: date(r.created_at),
});
const COLUMNS = sql`id, product, listing_id, amount_paise, status, provider, provider_order_id,
  valid_from, valid_until, refunded_at, created_at`;

/**
 * After a refund, inside its transaction: passes (or boosts of the same listing) bought on top of
 * the refunded one start that much earlier. Without this, refunding the first of two would leave
 * the member with its time as well.
 */
export async function closeRefundGapIn(tx: Database, purchaseId: string) {
  await sql`
    update public.purchases later
       set valid_from = later.valid_from - gap.unused, valid_until = later.valid_until - gap.unused
      from (select user_id, product, listing_id, valid_until,
                   valid_until - greatest(valid_from, now()) as unused
              from public.purchases where id = ${purchaseId}) gap
     where later.user_id = gap.user_id and later.product = gap.product and later.status = 'paid'
       and later.listing_id is not distinct from gap.listing_id
       and later.valid_from >= gap.valid_until and gap.unused > interval '0'`.execute(tx);
}

export function pgPaymentsRepository(db: Database): PaymentsRepository {
  return {
    async products(locale) {
      const { rows } = await sql<{
        code: ProductCode;
        name: string;
        price_paise: string | number;
        duration_days: number;
      }>`select code, ${locale === 'hi' ? sql`name_hi` : sql`name_en`} as name, price_paise, duration_days
           from ref.products where is_active order by code`.execute(db);
      return rows.map((r) => ({
        code: r.code,
        name: r.name,
        pricePaise: Number(r.price_paise),
        durationDays: r.duration_days,
      }));
    },

    async byIdempotencyKey(userId, key) {
      const { rows } = await sql<PurchaseRecord>`select ${COLUMNS} from public.purchases
        where idempotency_key = ${key}::uuid and user_id = ${userId}`.execute(db);
      return rows[0] ? toPurchase(rows[0]) : null;
    },

    async prepare(userId, product, listingId) {
      const p = await sql<{ price_paise: string | number }>`select price_paise from ref.products
        where code = ${product}::public.product_code and is_active`.execute(db);
      if (!p.rows[0]) return { status: 'not_available' };
      if (product === 'listing_boost_7d') {
        const l = await sql`select 1 from public.listings where id = ${listingId}
          and owner_id = ${userId} and status = 'active' and deleted_at is null`.execute(db);
        if (!l.rows.length) return { status: 'listing' };
      }
      return { status: 'ok', amountPaise: Number(p.rows[0].price_paise) };
    },

    async createPurchase(input) {
      const { rows } = await sql<PurchaseRecord>`
        insert into public.purchases
          (user_id, product, listing_id, amount_paise, provider, provider_order_id, idempotency_key)
        values (${input.userId}, ${input.product}::public.product_code, ${input.listingId},
                ${input.amountPaise}, ${input.provider}, ${input.providerOrderId},
                ${input.idempotencyKey}::uuid)
        returning ${COLUMNS}`.execute(db);
      return toPurchase(rows[0]!);
    },

    async purchases(userId) {
      const { rows } = await sql<PurchaseRecord>`select ${COLUMNS} from public.purchases
        where user_id = ${userId} and status <> 'created'
        order by created_at desc limit 100`.execute(db);
      return rows.map(toPurchase);
    },

    async entitlements(userId) {
      const { rows } = await sql<{
        product: ProductCode;
        listing_id: string | null;
        until: Date | string;
      }>`
        select product, listing_id, max(valid_until) as until from public.purchases
         where user_id = ${userId} and status = 'paid' and valid_until > now()
         group by product, listing_id`.execute(db);
      const pass = rows.find((r) => r.product === 'move_pass_30d');
      return {
        movePassUntil: pass ? date(pass.until) : null,
        boosts: rows
          .filter((r) => r.product === 'listing_boost_7d' && r.listing_id)
          .map((r) => ({ listingId: r.listing_id!, validUntil: date(r.until) })),
      };
    },

    async hasMovePass(userId) {
      const { rows } = await sql`select 1 from public.purchases where user_id = ${userId}
        and product = 'move_pass_30d' and status = 'paid' and valid_until > now() limit 1`.execute(
        db,
      );
      return rows.length > 0;
    },

    async recordEvent(provider, eventId, type, payload) {
      const ins = await sql<{ id: string }>`
        insert into private.payment_events (provider, event_id, event_type, payload)
        values (${provider}, ${eventId}, ${type}, ${JSON.stringify(payload)}::jsonb)
        on conflict (event_id) do nothing returning id`.execute(db);
      if (ins.rows.length) return true;
      const seen = await sql<{ processed: boolean }>`select processed_at is not null as processed
        from private.payment_events where event_id = ${eventId}`.execute(db);
      return !seen.rows[0]?.processed;
    },

    async markProcessed(eventId) {
      await sql`update private.payment_events set processed_at = coalesce(processed_at, now())
                 where event_id = ${eventId}`.execute(db);
    },

    async applyPayment(p) {
      return db.transaction().execute(async (tx) => {
        const { rows } = await sql<
          PurchaseRecord & {
            user_id: string | null;
            duration_days: number;
            provider_payment_id: string | null;
          }
        >`
          select ${COLUMNS}, user_id, provider_payment_id, (select duration_days from ref.products r where r.code = pu.product) as duration_days
            from public.purchases pu where provider_order_id = ${p.orderId}
            for update`.execute(tx);
        const pu = rows[0];
        // Razorpay lets a member retry a failed attempt on the same order, so a capture still
        // pays an order an earlier failed attempt marked `failed`.
        // `payment.captured` and `order.paid` both arrive for one payment: the second is a repeat.
        // Another payment for it is not a repeat: money was taken twice, and somebody must refund it.
        if (pu && (pu.status === 'paid' || pu.status === 'refunded'))
          return p.captured && pu.provider_payment_id && pu.provider_payment_id !== p.paymentId
            ? ('second_payment' as const)
            : ('duplicate' as const);
        if (!pu || !(pu.status === 'created' || (p.captured && pu.status === 'failed')))
          return 'ignored' as const;
        if (!p.captured) {
          await sql`update public.purchases set status = 'failed' where id = ${pu.id}`.execute(tx);
          return 'failed' as const;
        }
        if (Number(pu.amount_paise) !== p.amountPaise) return 'amount_mismatch' as const;
        // Two orders paid at the same moment stack one after the other, never side by side.
        if (pu.user_id)
          await sql`select pg_advisory_xact_lock(hashtextextended(${`entitlement:${pu.user_id}`}, 0))`.execute(
            tx,
          );
        // Stacks on the same entitlement still running (Move Pass; a boost of the same listing).
        const until = await sql<{ from: Date }>`
          select greatest(now(), coalesce(max(valid_until), now())) as "from" from public.purchases
           where user_id = ${pu.user_id} and product = ${pu.product}::public.product_code
             and status = 'paid' and listing_id is not distinct from ${pu.listing_id}`.execute(tx);
        const from = until.rows[0]!.from;
        const paid = await sql<{ valid_until: Date }>`
          update public.purchases
             set status = 'paid', provider_payment_id = ${p.paymentId}, valid_from = ${from},
                 valid_until = ${from}::timestamptz + make_interval(days => ${pu.duration_days ?? 1}::int)
           where id = ${pu.id} returning valid_until`.execute(tx);
        if (pu.product === 'listing_boost_7d' && pu.listing_id)
          await sql`update public.listings
                       set boost_until = greatest(coalesce(boost_until, now()), ${paid.rows[0]!.valid_until})
                     where id = ${pu.listing_id}`.execute(tx);
        if (pu.user_id)
          await sql`insert into public.notifications (user_id, type, title_key, params, deep_link)
            values (${pu.user_id}, ${pu.product === 'move_pass_30d' ? 'payment.move_pass' : 'payment.boost'},
                    ${`notifications.payment.${pu.product === 'move_pass_30d' ? 'movePass' : 'boost'}`},
                    jsonb_build_object('purchaseId', ${pu.id}::text), 'flatrimony://move-pass')`.execute(
            tx,
          );
        return 'paid' as const;
      });
    },

    async applyProviderRefund(r) {
      return db.transaction().execute(async (tx) => {
        const { rows } = await sql<{
          id: string;
          status: string;
          amount_paise: string | number;
          product: string;
          listing_id: string | null;
        }>`select id, status::text as status, amount_paise, product::text as product, listing_id
             from public.purchases where provider_payment_id = ${r.paymentId} for update`.execute(
          tx,
        );
        const pu = rows[0];
        if (!pu || pu.status !== 'paid') return 'ignored' as const;
        if (r.amountPaise < Number(pu.amount_paise)) return 'partial' as const;
        await sql`update public.purchases set status = 'refunded', refunded_at = now(),
                     refund_reason = 'Refunded at the payment provider'
                   where id = ${pu.id}`.execute(tx);
        await closeRefundGapIn(tx, pu.id);
        if (pu.product === 'listing_boost_7d' && pu.listing_id)
          await sql`update public.listings set boost_until = (
                      select max(valid_until) from public.purchases
                       where listing_id = ${pu.listing_id} and product = 'listing_boost_7d' and status = 'paid')
                     where id = ${pu.listing_id}`.execute(tx);
        return 'refunded' as const;
      });
    },

    async pendingOrder(userId, orderId) {
      const { rows } = await sql<{
        amount_paise: string | number;
      }>`select amount_paise from public.purchases
        where provider_order_id = ${orderId} and user_id = ${userId} and status = 'created'`.execute(
        db,
      );
      return rows[0] ? { amountPaise: Number(rows[0].amount_paise) } : null;
    },

    async playOrder(userId, orderId) {
      const { rows } = await sql<{
        id: string;
        provider_order_id: string;
        product: ProductCode;
        listing_id: string | null;
        amount_paise: string | number;
        status: PurchaseRow['status'];
        provider_payment_id: string | null;
      }>`select id, provider_order_id, product, listing_id, amount_paise, status, provider_payment_id
           from public.purchases
          where (provider_order_id = ${orderId} or id::text = ${orderId}) and user_id = ${userId}
            and provider = 'play_billing'`.execute(db);
      const r = rows[0];
      return r
        ? {
            id: r.id,
            providerOrderId: r.provider_order_id,
            product: r.product,
            listingId: r.listing_id,
            amountPaise: Number(r.amount_paise),
            status: r.status,
            providerPaymentId: r.provider_payment_id,
          }
        : null;
    },

    async paymentIdTaken(paymentId, exceptPurchaseId) {
      const { rows } = await sql`select 1 from public.purchases
        where provider_payment_id = ${paymentId} and id <> ${exceptPurchaseId}`.execute(db);
      return rows.length > 0;
    },
  };
}
