-- 0060 — The selfie liveness check (FR-VER-04, P1; docs/05 §8.4).
--
-- A member who is DigiLocker-verified and has a profile photo takes a selfie with the liveness
-- provider (its own page, like DigiLocker's). The provider says whether a live person took it and
-- whether that person matches the profile photos; the API records the attempt in
-- public.verifications (type 'selfie', which the enum already has) and, on a pass, sets the
-- profile's selfie badge. No selfie image or face data is ever stored here: the provider keeps it
-- under its own retention terms (to be set with the vendor, which is Blocked on the founder).
--
-- New failure codes: `not_live` (a photo of a photo, a screen, a mask) and `face_mismatch` (live,
-- but not the person in the profile photos).
--
-- Expand-only: a column with a default, a wider check and a deferred consistency trigger.

alter table public.profiles
  add column has_selfie_badge boolean not null default false;
comment on column public.profiles.has_selfie_badge is
  'The selfie liveness check passed (FR-VER-04): backed by a verified selfie verification.';

alter table public.verifications
  drop constraint verifications_failure_code_values_chk,
  add constraint verifications_failure_code_values_chk check (
    failure_code in ('name_mismatch', 'underage', 'provider_error', 'user_cancelled', 'identity_in_use',
                     'banned', 'email_in_use', 'not_live', 'face_mismatch'));

-- Badge ↔ verified selfie consistency (deferred: checked at commit).
create or replace function private.check_profile_selfie_badge() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  badge boolean;
begin
  if tg_table_name = 'profiles' then
    uid := new.id;
  elsif tg_op = 'DELETE' then
    uid := old.user_id;
  else
    uid := new.user_id;
  end if;

  select has_selfie_badge into badge from public.profiles where id = uid;
  if not found then
    return null;  -- profile deleted (cascade)
  end if;
  if badge and not exists (
    select 1 from public.verifications v
     where v.user_id = uid and v.type = 'selfie' and v.status = 'verified') then
    raise exception 'selfie_badge_unverified' using errcode = '23514',
      detail = 'has_selfie_badge needs a verified selfie check';
  end if;
  return null;
end $$;
revoke execute on function private.check_profile_selfie_badge() from public, anon, authenticated;

create constraint trigger profiles_selfie_badge_verified
  after insert or update of has_selfie_badge on public.profiles
  deferrable initially deferred
  for each row execute function private.check_profile_selfie_badge();

create constraint trigger verifications_selfie_badge_verified
  after update or delete on public.verifications
  deferrable initially deferred
  for each row execute function private.check_profile_selfie_badge();
