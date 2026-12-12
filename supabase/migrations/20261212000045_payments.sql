-- FR-PAY-01..04 (v1.1): purchases of Move Pass and listing boosts, and the payment provider's
-- webhook events. Entitlements come only from a verified webhook (`paid`), never from the app.
-- Razorpay is mocked until the founder's account exists (T0.8/T0.9); prices are the founder's
-- (ref.products stays empty until an admin sets them; nothing is seeded).
--
-- docs/04 §6.12, with these changes:
--   * a boost names its listing, Move Pass none;
--   * paid ⇔ payment id and validity; refunds record when, why and by whom;
--   * `user_id` is set null when an account is purged (purchase records are kept for accounts);
--   * webhook events: one row per provider event id (idempotency), payload kept for audit.
-- API-only: RLS on, no client grants.
create table public.purchases (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid references public.profiles (id) on delete set null,
  product             public.product_code not null,
  listing_id          uuid references public.listings (id) on delete set null,
  amount_paise        bigint not null,
  currency            char(3) not null default 'INR',
  provider            text not null,
  provider_order_id   text not null unique,
  provider_payment_id text unique,
  status              public.purchase_status not null default 'created',
  valid_from          timestamptz,
  valid_until         timestamptz,
  idempotency_key     uuid not null unique,
  refunded_at         timestamptz,
  refund_reason       text,
  refunded_by         uuid references auth.users (id) on delete set null,          -- staff (may have no profile)
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint purchases_amount_chk check (amount_paise > 0),
  constraint purchases_currency_chk check (currency = 'INR'),
  constraint purchases_provider_chk check (provider in ('razorpay', 'play_billing', 'mock')),
  constraint purchases_listing_chk check ((product = 'listing_boost_7d') = (listing_id is not null)
                                          or (product = 'listing_boost_7d' and status <> 'created')),
  constraint purchases_paid_chk check (
    status not in ('paid', 'refunded')
    or (provider_payment_id is not null and valid_from is not null and valid_until > valid_from)),
  constraint purchases_refund_chk check ((status = 'refunded') = (refunded_at is not null)
    and (refunded_at is null or char_length(btrim(coalesce(refund_reason, ''))) between 1 and 500))
);
create index purchases_user_idx on public.purchases (user_id, created_at desc);
create index purchases_entitlement_idx on public.purchases (user_id, product, valid_until)
  where status = 'paid';

create trigger purchases_set_updated_at before update on public.purchases
  for each row execute function public.set_updated_at();

create table private.payment_events (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null,
  event_id     text not null unique,
  event_type   text not null,
  payload      jsonb not null,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  constraint payment_events_payload_chk check (jsonb_typeof(payload) = 'object')
);

alter table public.purchases enable row level security;
alter table private.payment_events enable row level security;
revoke all on public.purchases, private.payment_events from public, anon, authenticated;

comment on table public.purchases is 'FR-PAY: a Move Pass or listing boost purchase; entitlement only once paid (verified webhook)';
comment on table private.payment_events is 'FR-PAY-02: payment provider webhook events, one per event id';
