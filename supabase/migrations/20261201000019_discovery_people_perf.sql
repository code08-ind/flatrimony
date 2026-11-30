-- 0019 — Faster people-mode candidates (T4.7; NFR-PERF-02; docs/04 §15.14).
--
-- At 50,000 members (docs/04 §17) the 0017 version of private.discovery_people took 350–970 ms:
-- it checked every member with an overlapping budget against the viewer's commute zone with a
-- spherical (geography) polygon test or a shared-area subquery, row by row. This version returns
-- the same members (checked on the T4.7 data set) in a fraction of the time:
--
--   * "near" first: members whose commute zone meets the viewer's, found through the zones' GiST
--     index (bounding boxes) and confirmed with a planar intersection test, plus members sharing a
--     preferred area when either side has no zone yet. The planar test can only differ from the
--     spherical one for zones that barely touch (by well under a metre over a commute zone's
--     size), far below a zone's own accuracy; it is ~2.5x cheaper on large zones;
--   * the viewer's own swipes and blocks are read once (a few rows) instead of probed per member.
--
-- The filters themselves are unchanged (see 0017 for each rule and why).

create or replace function private.discovery_people(viewer uuid, max_rows integer default 300)
returns table (target_id uuid)
language sql stable
security definer
set search_path = ''
as $$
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
   order by o.last_active_at desc, o.id
   limit least(greatest(coalesce(max_rows, 300), 0), 300)
$$;

revoke execute on function private.discovery_people(uuid, integer) from public, anon, authenticated;
