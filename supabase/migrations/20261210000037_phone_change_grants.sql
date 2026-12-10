-- FR-AUTH-03: changing the phone number needs a code on BOTH numbers. Supabase Auth texts the new
-- number itself (through the Send SMS hook) and checks that code; the old number is checked by
-- the API (a fresh sign-in code within 5 minutes, as for account deletion), which then records a
-- short-lived grant here. The Send SMS hook texts a phone-change code only when a live grant names
-- that new number, so the old-number step cannot be skipped by calling Auth directly.
-- Only the new number's HMAC is kept (docs/03 §13.1); the row goes with the account.
create table private.phone_change_grants (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  new_phone_hash bytea not null,
  expires_at     timestamptz not null,
  created_at     timestamptz not null default now(),
  constraint phone_change_grants_window_chk check (expires_at > created_at)
);

alter table private.phone_change_grants enable row level security;
revoke all on private.phone_change_grants from public, anon, authenticated;

comment on table private.phone_change_grants is
  'FR-AUTH-03: the old number was confirmed; the hook may text a code to this new number until expires_at';
