-- 0032 — What the admin API needs from the database (T6.2; FR-ADM-03; PRD §9.4; docs/04 §15.26).
--
-- * A ban by identity names the moderation action that made it (`action_id`), so an upheld appeal
--   against that ban lifts exactly its rows (phone, devices, DigiLocker) and nothing else.
-- * An appeal's restore (a `restore` whose details carry `appealOf`, the appealed action) lifts a
--   review hold (T6.4) only when the appealed action was the pause itself: upholding an appeal
--   against an old warning must not release an account held for broker review.

alter table private.banned_identities
  add column action_id uuid references private.moderation_actions(id) on delete set null;
create index banned_identities_action_idx on private.banned_identities (action_id)
  where action_id is not null;
comment on column private.banned_identities.action_id is
  'The ban action that made this row (T6.2); an upheld appeal against it removes the row.';

create or replace function private.apply_review_hold() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.target_user is null then
    return null;
  end if;
  if new.action::text = 'pause' then
    update public.profiles
       set hold_was_paused = case when review_hold_at is null then is_paused else hold_was_paused end,
           is_paused = true, review_hold_at = coalesce(review_hold_at, new.created_at)
     where id = new.target_user;
  elsif new.action::text = 'restore' and new.content_id is null
        and (new.details ->> 'appealOf' is null
             or exists (select 1 from private.moderation_actions a
                         where a.id = (new.details ->> 'appealOf')::uuid and a.action::text = 'pause')) then
    update public.profiles set is_paused = hold_was_paused, review_hold_at = null, hold_was_paused = false
     where id = new.target_user and review_hold_at is not null;
  end if;
  return null;
end $$;
revoke execute on function private.apply_review_hold() from public, anon, authenticated;
