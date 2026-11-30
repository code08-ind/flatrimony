-- pgTAP: people-mode candidates after the T4.7 rewrite (migration 0019). The paths it changed:
-- commute zones found through the index and a planar test, the shared-area fallback when either
-- member has no zone, and the viewer's swipes and blocks read once. The other rules are covered by
-- 0017_discovery_candidates.test.sql, which runs against the same function.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

create function pg_temp.member(id uuid, name text, area smallint) returns void language plpgsql as $$
begin
  insert into auth.users (id, aud, role, phone)
    values (id, 'authenticated', 'authenticated', '9196' || lpad((abs(hashtext(id::text)) % 100000000)::text, 8, '0'));
  insert into public.profiles (id, display_name, intent, category, is_identity_verified, verified_gender)
    values (id, name, 'need_room', 'professional', true, 'female');
  insert into public.preferences (user_id, budget_min_inr, budget_max_inr, move_in_from, move_in_to)
    values (id, 10000, 25000, '2026-12-01', '2026-12-31');
  insert into public.lifestyle (user_id, bedtime, wake_time, cleaning, smoking, pets, food)
    values (id, '23:00', '07:00', 'daily', 'no', 'ok', 'veg');
  insert into public.preference_areas (user_id, area_id) values (id, area);
end $$;

-- A zone: a circle of `metres` around a point.
create function pg_temp.zone(id uuid, lng float8, lat float8, metres float8) returns void language sql as $$
  insert into public.commute_zones (user_id, travel_mode, max_minutes, zone)
  values (id, 'car', 45,
    extensions.st_multi(extensions.st_buffer(extensions.st_point(lng, lat)::extensions.geography, metres)::extensions.geometry)::extensions.geography)
  on conflict (user_id) do update set zone = excluded.zone $$;

create function pg_temp.sees(viewer uuid, target uuid) returns boolean language sql as $$
  select exists (select 1 from private.discovery_people(viewer) p where p.target_id = target) $$;

-- Areas 1 (Gurugram) and 2 (Noida) are ~30 km apart.
select pg_temp.member('00000000-0000-4000-8000-0000000019a0', 'Viewer', 1::smallint);
select pg_temp.member('00000000-0000-4000-8000-0000000019a1', 'Asha', 2::smallint);   -- other area, zone meets the viewer's
select pg_temp.member('00000000-0000-4000-8000-0000000019a2', 'Bela', 1::smallint);   -- same area, zone far away
select pg_temp.member('00000000-0000-4000-8000-0000000019a3', 'Charu', 1::smallint);  -- same area, no zone
select pg_temp.member('00000000-0000-4000-8000-0000000019a4', 'Diya', 2::smallint);   -- other area, no zone

select pg_temp.zone('00000000-0000-4000-8000-0000000019a0', 77.089, 28.495, 6000);
select pg_temp.zone('00000000-0000-4000-8000-0000000019a1', 77.14, 28.50, 3000);       -- ~5 km east: overlaps
select pg_temp.zone('00000000-0000-4000-8000-0000000019a2', 77.365, 28.627, 3000);     -- Noida: no overlap

select ok(pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a1'),
  '1. zones that meet count, whatever the areas');
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a2'),
  '2. two zones that do not meet: out, even with a shared area');
select ok(pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3'),
  '3. the other member has no zone yet: a shared area counts');
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a4'),
  '4. no zone and no shared area: out');

-- Without the viewer's zone, the areas decide for everyone.
delete from public.commute_zones where user_id = '00000000-0000-4000-8000-0000000019a0';
select ok(pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a2')
      and not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a1'),
  '5. a viewer without a zone sees the shared area, zones or not');
select pg_temp.zone('00000000-0000-4000-8000-0000000019a0', 77.089, 28.495, 6000);

-- The viewer's swipes, read once.
insert into public.swipes (swiper_id, target_id, action, created_at)
  values ('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3', 'pass', now() - interval '40 days');
select ok(pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3'),
  '6. a pass over 30 days old comes back');
update public.swipes set created_at = now() - interval '5 days'
 where swiper_id = '00000000-0000-4000-8000-0000000019a0' and target_id = '00000000-0000-4000-8000-0000000019a3';
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3'),
  '7. a recent pass hides the person');
insert into public.swipes (swiper_id, target_id, action)
  values ('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a1', 'super_like');
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a1'),
  '8. a super like hides the person for good');
-- Someone else's swipe on the same person changes nothing for the viewer.
insert into public.swipes (swiper_id, target_id, action)
  values ('00000000-0000-4000-8000-0000000019a2', '00000000-0000-4000-8000-0000000019a3', 'like');
delete from public.swipes where swiper_id = '00000000-0000-4000-8000-0000000019a0';
select ok(pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3'),
  '9. only the viewer''s own swipes count');

-- Blocks, read once: the viewer blocking someone hides them too.
insert into public.blocks (blocker_id, blocked_id)
  values ('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3');
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a3'),
  '10. someone the viewer blocked is out');
insert into public.blocks (blocker_id, blocked_id)
  values ('00000000-0000-4000-8000-0000000019a2', '00000000-0000-4000-8000-0000000019a0');
delete from public.commute_zones where user_id = '00000000-0000-4000-8000-0000000019a0';
select ok(not pg_temp.sees('00000000-0000-4000-8000-0000000019a0', '00000000-0000-4000-8000-0000000019a2'),
  '11. someone who blocked the viewer is out (seen without the block: test 5)');

select * from finish();
rollback;
