-- docs/07 S5 (decided 2026-12-14): a banned member appeals the ban from the app's sign-in screen,
-- as other apps do (Tinder's Appeal Center, Instagram's "Disagree with decision" after sign-in):
-- they prove the number is theirs with a one-time code sent to it, then read their appeal's status
-- or write one. The code gives no session: only this one appeal (public.appeals, admins decide).
--
-- One row per banned account: the code's hash (never the code), its expiry and wrong tries; a
-- verified code becomes a short-lived ticket (its hash only) for writing the appeal. Sends are
-- counted per day so a number cannot be flooded. API-only: RLS on, no client grants.
create table private.ban_appeal_codes (
  user_id           uuid primary key references auth.users (id) on delete cascade,
  code_hash         bytea,
  code_expires_at   timestamptz,
  attempts          smallint not null default 0,
  sends             smallint not null default 0,
  sends_day         date not null default (now() at time zone 'Asia/Kolkata')::date,
  last_sent_at      timestamptz,
  ticket_hash       bytea,
  ticket_expires_at timestamptz,
  constraint ban_appeal_codes_code_chk check (
    (code_hash is null) = (code_expires_at is null)
    and (code_hash is null or octet_length(code_hash) = 32)),
  constraint ban_appeal_codes_ticket_chk check (
    (ticket_hash is null) = (ticket_expires_at is null)
    and (ticket_hash is null or octet_length(ticket_hash) = 32)),
  constraint ban_appeal_codes_attempts_chk check (attempts between 0 and 5),
  constraint ban_appeal_codes_sends_chk check (sends between 0 and 5)
);
create unique index ban_appeal_codes_ticket_key on private.ban_appeal_codes (ticket_hash)
  where ticket_hash is not null;

alter table private.ban_appeal_codes enable row level security;
revoke all on private.ban_appeal_codes from public, anon, authenticated;

comment on table private.ban_appeal_codes is 'S5: one-time codes and tickets for a banned member''s appeal (hashes only)';
