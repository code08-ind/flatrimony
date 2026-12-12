-- FR-MOVE-03 (v1.1): each member's deposit share for a stay and to whom it was paid. One member
-- records the shares; each member acknowledges their own ("yes, that is what I paid"). Recording
-- again clears the acknowledgements (the recorder's own share counts as acknowledged).
--
-- docs/04 §6.8, with these changes: `paid_to` is required (1–80 visible characters, never account
-- numbers: the API hides contact details); `recorded_by` (set null when that account is purged);
-- `acknowledged_at`. Amounts are whole rupees, 0–50,00,000 (a sanity bound).
-- API-only: RLS on, no client grants.
create table public.deposit_shares (
  stay_id         uuid not null references public.stays (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  amount_inr      integer not null,
  paid_to         text not null,
  recorded_by     uuid references public.profiles (id) on delete set null,
  recorded_at     timestamptz not null default now(),
  acknowledged_at timestamptz,
  primary key (stay_id, user_id),
  constraint deposit_shares_amount_chk check (amount_inr between 0 and 5000000),
  constraint deposit_shares_paid_to_chk check (char_length(btrim(paid_to)) between 1 and 80)
);

alter table public.deposit_shares enable row level security;
revoke all on public.deposit_shares from public, anon, authenticated;

comment on table public.deposit_shares is 'FR-MOVE-03: each member''s deposit share and to whom it was paid, acknowledged by that member';
