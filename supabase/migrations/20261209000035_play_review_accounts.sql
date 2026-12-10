-- 0035 — Play review accounts (T7.1; founder decision 9 Dec 2026; docs/launch/play-store.md).
--
-- Google Play's reviewers sign in with test numbers (Supabase test OTPs) and must reach chat and
-- meet-ups, which open only to DigiLocker-verified members. An admin marks those accounts as review
-- accounts (POST /v1/admin/review-accounts): they are recorded as verified without DigiLocker (the
-- one exception to "DigiLocker only", recorded in docs/07) and matched with each other.
--
-- The wall: review accounts and real members never meet. private.same_review_world(a, b) is true
-- when both or neither are review accounts; the decks use it, and triggers refuse a like or a
-- match across it, whatever the code above does.

create table private.review_accounts (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  -- The admin who marked it (staff need no member profile; the audit log keeps the record if
  -- that account is deleted).
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now()
);

alter table private.review_accounts enable row level security;
revoke all on private.review_accounts from public, anon, authenticated;

comment on table private.review_accounts is
  'Play review accounts (T7.1): verified by an admin, not DigiLocker; never meet real members.';

create function private.same_review_world(a uuid, b uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from private.review_accounts r where r.user_id = a)
       = exists (select 1 from private.review_accounts r where r.user_id = b)
$$;
revoke execute on function private.same_review_world(uuid, uuid) from public, anon, authenticated;

-- Likes and matches never cross the wall.
create function private.check_review_world() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  a uuid;
  b uuid;
begin
  if tg_table_name = 'swipes' then
    a := new.swiper_id;
    b := new.target_id;
  else
    a := new.user_a;
    b := new.user_b;
  end if;
  if not private.same_review_world(a, b) then
    raise exception 'review_world' using errcode = '23514',
      detail = 'A Play review account and a real member cannot meet';
  end if;
  return new;
end $$;

create trigger swipes_review_world before insert on public.swipes
  for each row execute function private.check_review_world();
create trigger matches_review_world before insert on public.matches
  for each row execute function private.check_review_world();

-- The decks (0017, 0019) with the wall added.
CREATE OR REPLACE FUNCTION private.discovery_rooms(viewer uuid, max_rows integer DEFAULT 300)
 RETURNS TABLE(listing_id uuid, target_id uuid, is_locked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with v as (
    select p.id, p.is_identity_verified,
           case when p.is_identity_verified then p.verified_gender end as gender,
           pr.budget_min_inr, pr.budget_max_inr, pr.move_in_from, pr.move_in_to,
           pr.flatmate_gender_pref, l.food, l.smoking, l.pets, l.guests, cz.zone
      from public.profiles p
      join public.preferences pr on pr.user_id = p.id
      join public.lifestyle l on l.user_id = p.id
      left join public.commute_zones cz on cz.user_id = p.id
     where p.id = viewer and p.deleted_at is null
       and (p.suspended_until is null or p.suspended_until <= now())
  )
  select lst.id, lst.owner_id,
         (not v.is_identity_verified and r.gender_rule <> 'any') as is_locked
    from v
    join public.listings lst on lst.status = 'active' and lst.deleted_at is null
    join public.listing_rules r on r.listing_id = lst.id
    join public.profiles o on o.id = lst.owner_id
   where o.id <> v.id
     and o.deleted_at is null and not o.is_paused
     and (o.suspended_until is null or o.suspended_until <= now())
     -- budget: the room's rent in the viewer's range (the card shows the true monthly cost)
     and lst.rent_per_person_inr between v.budget_min_inr and v.budget_max_inr
     -- move-in: within 30 days of the viewer's window
     and lst.available_from between v.move_in_from - 30 and v.move_in_to + 30
     -- commute zone, or a preferred area until the zone is computed
     and (
       (v.zone is not null and extensions.st_intersects(lst.location_exact, v.zone))
       or (v.zone is null and exists (
             select 1 from public.preference_areas pa
              where pa.user_id = v.id and pa.area_id = lst.area_id))
     )
     -- the room's rules vs the viewer's habits
     and (r.food_rule = 'any'
          or (r.food_rule = 'veg_only' and v.food in ('veg', 'vegan'))
          or (r.food_rule = 'eggetarian_ok' and v.food in ('veg', 'vegan', 'eggetarian')))
     and (r.smoking_allowed or v.smoking = 'no')
     and (r.pets_allowed or v.pets <> 'have')
     and (r.guests_rule <> 'not_allowed' or v.guests is null or v.guests in ('never', 'rarely'))
     -- the room's gender rule: verified viewers must fit; unverified ones see it locked
     and (r.gender_rule = 'any'
          or not v.is_identity_verified
          or (r.gender_rule = 'female_only' and v.gender = 'female')
          or (r.gender_rule = 'male_only' and v.gender = 'male'))
     -- the viewer's flatmate preference vs the owner (owners of live rooms are verified)
     and (v.flatmate_gender_pref = 'any'
          or (v.flatmate_gender_pref = 'female_only' and o.is_identity_verified and o.verified_gender = 'female')
          or (v.flatmate_gender_pref = 'male_only' and o.is_identity_verified and o.verified_gender = 'male'))
     -- women-only (FR-SAFE-04): only DigiLocker-verified women, never anyone else
     and (o.category <> 'women_only'
          or (o.is_identity_verified and o.verified_gender = 'female' and v.gender = 'female'))
     -- this room not swiped (a pass returns after 30 days)
     and not exists (
       select 1 from public.swipes s
        where s.swiper_id = v.id and s.listing_id = lst.id
          and (s.action <> 'pass' or s.created_at > now() - interval '30 days'))
     -- no block either way
     and not exists (
       select 1 from public.blocks b
        where (b.blocker_id = v.id and b.blocked_id = o.id)
           or (b.blocker_id = o.id and b.blocked_id = v.id))
     -- Play review accounts and real members never see each other (T7.1; 0035)
     and private.same_review_world(v.id, o.id)
   order by o.last_active_at desc, lst.id
   limit least(greatest(coalesce(max_rows, 300), 0), 300)
$function$;

CREATE OR REPLACE FUNCTION private.discovery_people(viewer uuid, max_rows integer DEFAULT 300)
 RETURNS TABLE(target_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with v as (
    select p.id, p.intent,
           case when p.is_identity_verified then p.verified_gender end as gender,
           pr.budget_min_inr, pr.budget_max_inr, pr.move_in_from, pr.move_in_to,
           pr.flatmate_gender_pref, cz.zone
      from public.profiles p
      join public.preferences pr on pr.user_id = p.id
      join public.lifestyle l on l.user_id = p.id
      left join public.commute_zones cz on cz.user_id = p.id
     where p.id = viewer and p.deleted_at is null
       and (p.suspended_until is null or p.suspended_until <= now())
  ),
  -- commute zones meet; without both zones, a shared preferred area
  near as materialized (
    select ocz.user_id as id
      from v
      join public.commute_zones ocz
        on v.zone is not null
       and ocz.zone operator(extensions.&&) v.zone
       and extensions.st_intersects(v.zone::extensions.geometry, ocz.zone::extensions.geometry)
    union
    select b.user_id
      from v
      join public.preference_areas a on a.user_id = v.id
      join public.preference_areas b on b.area_id = a.area_id
     where v.zone is null
        or not exists (select 1 from public.commute_zones z where z.user_id = b.user_id)
  ),
  -- people the viewer swiped (a pass returns after 30 days)
  seen as materialized (
    select s.target_id as id
      from public.swipes s
     where s.swiper_id = viewer and s.listing_id is null
       and (s.action <> 'pass' or s.created_at > now() - interval '30 days')
  ),
  -- blocks either way
  blocked as materialized (
    select b.blocked_id as id from public.blocks b where b.blocker_id = viewer
    union
    select b.blocker_id from public.blocks b where b.blocked_id = viewer
  )
  select o.id
    from near
    cross join v
    join public.profiles o on o.id = near.id and o.id <> v.id
    join public.preferences opr on opr.user_id = o.id
    join public.lifestyle ol on ol.user_id = o.id
   where o.intent in ('need_room', 'pair_up')
     and o.deleted_at is null and not o.is_paused
     and (o.suspended_until is null or o.suspended_until <= now())
     -- budgets overlap
     and int4range(v.budget_min_inr, v.budget_max_inr, '[]')
         && int4range(opr.budget_min_inr, opr.budget_max_inr, '[]')
     -- move-in windows within 30 days of each other
     and daterange(v.move_in_from - 30, v.move_in_to + 30, '[]')
         && daterange(opr.move_in_from, opr.move_in_to, '[]')
     -- flatmate preferences both ways, on DigiLocker-verified genders only
     and (v.flatmate_gender_pref = 'any'
          or (v.flatmate_gender_pref = 'female_only' and o.is_identity_verified and o.verified_gender = 'female')
          or (v.flatmate_gender_pref = 'male_only' and o.is_identity_verified and o.verified_gender = 'male'))
     and (opr.flatmate_gender_pref = 'any'
          or (opr.flatmate_gender_pref = 'female_only' and v.gender = 'female')
          or (opr.flatmate_gender_pref = 'male_only' and v.gender = 'male'))
     -- women-only (FR-SAFE-04): only DigiLocker-verified women, never anyone else
     and (o.category <> 'women_only'
          or (o.is_identity_verified and o.verified_gender = 'female' and v.gender = 'female'))
     and not exists (select 1 from seen where seen.id = o.id)
     and not exists (select 1 from blocked where blocked.id = o.id)
     -- Play review accounts and real members never see each other (T7.1; 0035)
     and private.same_review_world(v.id, o.id)
   order by o.last_active_at desc, o.id
   limit least(greatest(coalesce(max_rows, 300), 0), 300)
$function$;
