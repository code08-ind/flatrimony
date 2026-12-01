-- 0022 — Broker signals (T5.2; docs/04 §6.9; FR-CHAT-05, FR-ADM-03).
--
-- Evidence that a member may be a broker or a scammer, for moderators and the broker score: the
-- chat's scam and broker words or a payment ask (T5.2), later duplicate photos, shared devices and
-- phones, many listings and reports. Written by the API and the worker only; clients never see it.
-- `details` carries ids and the rule that fired, never the message text (that stays in the chat,
-- under its own retention) and never phone numbers.

create table private.broker_signals (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  signal      text not null,
  weight      smallint not null,
  details     jsonb not null default '{}',
  created_at  timestamptz not null default now(),
  constraint broker_signals_signal_chk check (signal in (
    'dup_photo', 'shared_device', 'shared_phone', 'keyword', 'many_listings', 'payment_ask', 'report')),
  constraint broker_signals_weight_chk check (weight between 1 and 100),
  constraint broker_signals_details_chk check (
    jsonb_typeof(details) = 'object' and pg_column_size(details) <= 2000)
);
create index broker_signals_user_idx on private.broker_signals (user_id, created_at desc);

alter table private.broker_signals enable row level security;
revoke all on private.broker_signals from public, anon, authenticated;
