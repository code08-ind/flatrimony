/**
 * Refunds made in Google Play (FR-PAY-04; docs/05 §8.19): Google refunds a member, or takes a
 * payment back, without telling us. Every tick reads its Voided Purchases API and ends what was
 * bought, through the same `private.refund_purchase` as our own refunds. Safe to repeat: a purchase
 * already refunded is left alone.
 *   GET .../applications/{package}/purchases/voidedpurchases?startTime&type=0
 * https://developers.google.com/android-publisher/voided-purchases
 */
import { googleApi } from '@flatrimony/google-api';
import { sql } from 'kysely';
import type { Task } from '../runner.js';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
/** Google keeps voided purchases for 30 days; reading them all heals any missed run. */
const LOOK_BACK_MS = 29 * 24 * 60 * 60_000;
const MAX_PAGES = 20;

export interface PlayVoidedClient {
  /** Order ids Google voided (refunded, charged back or canceled) in the last weeks. */
  voidedOrders(signal: AbortSignal): Promise<string[]>;
}

export function googleVoidedPurchases(opts: {
  packageName: string;
  serviceAccountJson?: string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): PlayVoidedClient {
  const now = opts.now ?? Date.now;
  const google = googleApi({
    scope: SCOPE,
    serviceAccountJson: opts.serviceAccountJson,
    unavailable: (message) => new Error(message),
    fetchImpl: opts.fetchImpl,
    timeoutMs: 15_000,
    now: opts.now,
  });
  return {
    async voidedOrders(signal) {
      const orders = new Set<string>();
      let page: string | undefined;
      for (let i = 0; i < MAX_PAGES; i += 1) {
        const q = new URLSearchParams({
          startTime: String(now() - LOOK_BACK_MS),
          type: '0', // one-time products only: we sell no subscriptions
          ...(page ? { token: page } : {}),
        });
        const res = await google(
          `${API}/${encodeURIComponent(opts.packageName)}/purchases/voidedpurchases?${q.toString()}`,
          {},
          signal,
        );
        if (!res.ok) throw new Error(`google voided purchases answered ${res.status}`);
        const b = (await res.json()) as {
          voidedPurchases?: { orderId?: unknown }[];
          tokenPagination?: { nextPageToken?: unknown };
        };
        for (const v of b.voidedPurchases ?? [])
          if (typeof v.orderId === 'string' && v.orderId) orders.add(v.orderId);
        const next = b.tokenPagination?.nextPageToken;
        if (typeof next !== 'string' || !next) return [...orders];
        page = next;
      }
      // More than we read: better a failed (reported) task than refunds quietly missed.
      throw new Error('google voided purchases: too many pages');
    },
  };
}

export function playRefundSync(client: PlayVoidedClient): Task {
  return {
    name: 'payments.play-refunds',
    async run({ db, signal }) {
      const orders = await client.voidedOrders(signal);
      if (orders.length === 0) return { refunded: 0 };
      const { rows } = await sql<{ id: string; user_id: string | null }>`
        select id, user_id from public.purchases
         where provider = 'play_billing' and status = 'paid'
           and provider_payment_id = any(${orders}::text[])`.execute(db);
      let refunded = 0;
      for (const p of rows)
        await db.transaction().execute(async (tx) => {
          const done = await sql<{ ok: boolean }>`
            select private.refund_purchase(${p.id}, 'Refunded by Google Play', null) as ok`.execute(
            tx,
          );
          if (!done.rows[0]?.ok) return;
          await tx
            .insertInto('private.audit_log')
            .values({
              actor_id: null,
              actor_role: 'system',
              action: 'payment.play_refund',
              target_type: 'purchase',
              target_id: p.id,
            })
            .execute();
          refunded += 1;
        });
      return { refunded };
    },
  };
}
