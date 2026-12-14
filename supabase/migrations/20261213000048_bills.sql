-- FR-HOME-02 (v1.2): shared bills of a stay. One member records a bill (who paid, how much, the
-- split); each member's share is pending until the debtor or the payer marks it settled. The
-- payer's own share is settled from the start. A debtor pays through a UPI link to the payer's
-- UPI ID, which the payer saves once (encrypted at rest; never shown to anyone else).
--
-- docs/04 §6.8–6.9, with these changes: `paid_by` and `created_by` are set null when that account
-- is purged (the bill stays for the others); amounts are whole paise up to ₹10,00,000; a share
-- records who settled it; the UPI ID is encrypted with the user id as context.
-- API-only: RLS on, no client grants.
create table public.payment_handles (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  upi_vpa_enc bytea not null,
  updated_at  timestamptz not null default now()
);

create table public.bills (
  id           uuid primary key default gen_random_uuid(),
  stay_id      uuid not null references public.stays (id) on delete cascade,
  title        text not null,
  amount_paise bigint not null,
  paid_by      uuid references public.profiles (id) on delete set null,
  due_on       date,
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint bills_title_chk check (char_length(btrim(title)) between 1 and 60),
  constraint bills_amount_chk check (amount_paise between 1 and 100000000)
);
create index bills_stay_idx on public.bills (stay_id, created_at desc);

create table public.bill_shares (
  id           uuid primary key default gen_random_uuid(),
  bill_id      uuid not null references public.bills (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  amount_paise bigint not null,
  status       public.bill_share_status not null default 'pending',
  settled_at   timestamptz,
  settled_by   uuid references public.profiles (id) on delete set null,
  unique (bill_id, user_id),
  constraint bill_shares_amount_chk check (amount_paise between 0 and 100000000),
  constraint bill_shares_settled_chk check ((status = 'settled') = (settled_at is not null))
);
create index bill_shares_user_idx on public.bill_shares (user_id, status);

alter table public.payment_handles enable row level security;
alter table public.bills enable row level security;
alter table public.bill_shares enable row level security;
revoke all on public.payment_handles, public.bills, public.bill_shares from public, anon, authenticated;

comment on table public.payment_handles is 'FR-HOME-02: a member''s UPI ID (encrypted) for flatmates to pay them';
comment on table public.bills is 'FR-HOME-02: a shared bill of a stay, paid by one member';
comment on table public.bill_shares is 'FR-HOME-02: each member''s share of a bill, pending until settled';
