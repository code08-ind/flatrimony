-- 0069 — Sign-in by Google or an emailed code; no phone numbers for now (founder, 28 Dec 2026).
--
-- The account's identity becomes its confirmed email address. Phone columns stay, unused and
-- nullable, so phone sign-in can come back later. As with phones, only an HMAC of the address is
-- kept here (auth.users holds the address itself).

-- ---------------------------------------------------------------------------
-- One account per mailbox, and bans by mailbox
-- ---------------------------------------------------------------------------
alter table private.user_contact
  alter column phone_hash drop not null,
  add column email_hash bytea,
  add constraint user_contact_email_hash_len_chk check (octet_length(email_hash) = 32),
  add constraint user_contact_email_hash_key unique (email_hash),
  add constraint user_contact_any_chk check (coalesce(phone_hash, email_hash) is not null);

comment on column private.user_contact.email_hash is
  'HMAC of the canonical address (lower case, no +tag); auth.users holds the address';

alter table private.banned_identities
  add column email_hash bytea,
  add constraint banned_identities_email_hash_len_chk check (octet_length(email_hash) = 32),
  drop constraint banned_identities_any_chk,
  add constraint banned_identities_any_chk
    check (coalesce(phone_hash, email_hash, device_hash, digilocker_id_hash) is not null);
create index banned_identities_email_idx on private.banned_identities (email_hash)
  where email_hash is not null;

-- ---------------------------------------------------------------------------
-- Trusted contacts are reached by email. The address is AES-256-GCM in the API, as the number was;
-- the hint ("a…@gmail.com") is what the member sees on their list.
-- ---------------------------------------------------------------------------
alter table public.trusted_contacts
  alter column phone_enc drop not null,
  alter column phone_last4 drop not null,
  add column email_enc bytea,
  add column email_hint text,
  add constraint trusted_contacts_email_enc_chk check (
    octet_length(email_enc) >= 1 + 12 + 1 + 16 and get_byte(email_enc, 0) = 1),
  add constraint trusted_contacts_email_hint_chk check (
    char_length(email_hint) between 3 and 120 and public.is_display_text(email_hint)),
  add constraint trusted_contacts_pairs_chk check (
    (phone_enc is null) = (phone_last4 is null) and (email_enc is null) = (email_hint is null)),
  add constraint trusted_contacts_any_chk check (coalesce(phone_enc, email_enc) is not null);

-- ---------------------------------------------------------------------------
-- Auth hooks. Every account has an email address; a phone-only or anonymous sign-up is refused
-- before a user row exists. Passwords stay refused (anyone can call /signup with one).
-- ---------------------------------------------------------------------------
create or replace function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  address text := coalesce(event -> 'user' ->> 'email', '');
  phone   text := coalesce(event -> 'user' ->> 'phone', '');
begin
  if phone = '' and address ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 400,
      'message', 'Sign up with Google or an email address.'
    )
  );
end $$;

create or replace function public.hook_password_verification_attempt(event jsonb) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'decision', 'reject',
    'message', 'Sign in with Google or the one-time code sent to your email.',
    'should_logout_user', true
  )
$$;

-- `create or replace` keeps the grants of migration 0006; stated again so this file stands alone.
revoke execute on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_password_verification_attempt(jsonb) from public, anon, authenticated;
grant execute on function public.hook_password_verification_attempt(jsonb) to supabase_auth_admin;
