-- T4.7 (docs/04 §16, NFR-PERF-02): synthetic data for the discovery performance test.
--
-- 50,000 members and 10,000 listings (about 2,000 live), with preferences, habits, preferred areas,
-- commute zones for half of them and 300,000 earlier swipes: docs/04 §17's first-year sizes. Every
-- row hangs off an auth user whose phone starts with 9150 (+91 then 5: not an Indian mobile
-- number, so no real person), and discovery-cleanup.sql removes exactly this data. Run it on a local or staging copy only, never on
-- production; the runner (discovery.ts) refuses other databases.
--
-- One transaction with triggers off (session_replication_role = replica), as the integration
-- tests seed: the rows are written as the triggers would leave them (biodata completion);
-- location_public and the recurring-cost total are generated columns. Deterministic: setseed()
-- fixes the random numbers.

begin;
set local session_replication_role = replica;
select setseed(0.4207);

create temporary table perf_members on commit drop as
select n,
       gen_random_uuid() as id,
       random() as r_intent,
       random() as r_category,
       random() as r_verified,
       random() as r_gender,
       random() as r_pref,
       random() as r_zone,
       random() as r_active
  from generate_series(1, 50000) as n;

insert into auth.users (id, aud, role, phone, created_at, updated_at)
select id, 'authenticated', 'authenticated', '9150' || lpad(n::text, 8, '0'), now(), now()
  from perf_members;

-- 25% owners, 60% looking for a room, 15% pairing up; 10% women-only; 60% DigiLocker verified.
-- A women-only member is a verified woman or not verified yet (profiles_women_only_chk).
create temporary table perf_profiles on commit drop as
select m.n, m.id,
       (case when m.r_intent < 0.25 then 'have_room'
             when m.r_intent < 0.85 then 'need_room'
             else 'pair_up' end)::public.user_intent as intent,
       (case when m.r_category < 0.70 then 'professional'
             when m.r_category < 0.85 then 'student'
             when m.r_category < 0.95 then 'women_only'
             else 'relocating' end)::public.user_category as category,
       m.r_verified < 0.60 as verified,
       m.r_gender,
       m.r_pref, m.r_zone, m.r_active
  from perf_members m;

insert into public.profiles (id, display_name, date_of_birth, intent, category, locale,
                             verified_gender, is_identity_verified, biodata_completion,
                             last_active_at, created_at, updated_at)
select p.id,
       'Perf ' || p.n,
       date '1990-01-01' + (p.n % 3650),
       p.intent, p.category,
       (case when p.n % 5 = 0 then 'hi' else 'en' end)::public.app_locale,
       case when not p.verified then null
            when p.category = 'women_only' or p.r_gender < 0.45 then 'female'::public.verified_gender
            else 'male'::public.verified_gender end,
       p.verified,
       60 + (p.n % 41),
       now() - (p.r_active * interval '30 days'),
       now() - interval '60 days', now()
  from perf_profiles p;

-- Budgets from ₹6,000 to ₹40,000; move-in from December 2026 over three months.
insert into public.preferences (user_id, budget_min_inr, budget_max_inr, move_in_from, move_in_to,
                                lease_months, flatmate_gender_pref)
select p.id,
       b.lo, b.lo + 5000 + (p.n % 31) * 500,
       d.from_, d.from_ + 30 + (p.n % 31),
       11,
       (case when pr.verified_gender is not null and p.r_pref < 0.20
             then pr.verified_gender::text || '_only' else 'any' end)::public.gender_preference
  from perf_profiles p
  join public.profiles pr on pr.id = p.id
  cross join lateral (select 6000 + ((p.n * 7919) % 41) * 500 as lo) b
  cross join lateral (select date '2026-12-01' + ((p.n * 31) % 90) as from_) d;

insert into public.lifestyle (user_id, bedtime, wake_time, cleaning, smoking, pets, food, guests)
select p.id,
       time '21:30' + ((p.n % 7) * interval '30 minutes'),
       time '05:30' + ((p.n % 7) * interval '30 minutes'),
       (array['daily','few_times_week','weekly','rarely'])[1 + p.n % 4]::public.cleaning_level,
       (array['no','no','no','outside_only','yes'])[1 + p.n % 5]::public.smoking_habit,
       (array['ok','love','no','have'])[1 + p.n % 4]::public.pet_attitude,
       (array['veg','non_veg','eggetarian','non_veg','vegan'])[1 + p.n % 5]::public.food_habit,
       (array['never','rarely','sometimes','often'])[1 + p.n % 4]::public.frequency_level
  from perf_profiles p;

-- One to three preferred areas each.
insert into public.preference_areas (user_id, area_id)
select distinct p.id, a.id
  from perf_profiles p
  cross join lateral (
    select ar.id from ref.areas ar
     where ar.is_active
     order by md5(p.id::text || ar.id::text)
     limit 1 + p.n % 3
  ) a;

-- Half the members have a commute zone: a circle of 4–9 km around one of their areas.
insert into public.commute_zones (user_id, travel_mode, max_minutes, zone, source, computed_at)
select p.id,
       (array['car','two_wheeler','metro_transit'])[1 + p.n % 3]::public.travel_mode,
       30 + (p.n % 4) * 10,
       extensions.st_multi(
         extensions.st_buffer(ar.centroid::extensions.geography, 4000 + (p.n % 6) * 1000)::extensions.geometry
       )::extensions.geography,
       'fallback_radius', now()
  from perf_profiles p
  join lateral (
    select a.centroid from public.preference_areas pa join ref.areas a on a.id = pa.area_id
     where pa.user_id = p.id order by pa.area_id limit 1
  ) ar on true
 where p.r_zone < 0.5;

-- 10,000 listings from owners (one each for the first 10,000 owners), 20% live; the rest paused,
-- expired or drafts. A room within ~3 km of its area's centre.
create temporary table perf_listings on commit drop as
select row_number() over (order by p.n) as k, gen_random_uuid() as id, p.id as owner_id, p.category
  from perf_profiles p
 where p.intent = 'have_room'
 order by p.n
 limit 10000;

insert into public.listings (id, owner_id, status, title, area_id, location_exact,
                             bhk, room_type, furnishing, available_from, total_flatmates,
                             current_flatmates, rent_per_person_inr, deposit_per_person_inr,
                             published_at, last_confirmed_at, expires_at)
select l.id, l.owner_id,
       (case when l.k % 5 = 0 then 'active'
             when l.k % 5 = 1 then 'expired'
             when l.k % 5 = 2 then 'paused'
             else 'draft' end)::public.listing_status,
       'Room in a shared flat ' || l.k,
       a.id,
       loc.g,
       2 + (l.k % 3)::smallint,
       (case when l.k % 4 = 0 then 'shared' else 'private' end)::public.room_type,
       (array['unfurnished','semi_furnished','furnished'])[1 + l.k % 3]::public.furnishing_level,
       date '2026-12-01' + ((l.k * 13) % 100)::int,
       3, 2,
       8000 + ((l.k * 37) % 49) * 500,
       16000 + ((l.k * 37) % 49) * 1000,
       case when l.k % 5 in (0, 1, 2) then now() - interval '3 days' end,
       case when l.k % 5 in (0, 1, 2) then now() - interval '3 days' end,
       case when l.k % 5 = 0 then now() + interval '25 days'
            when l.k % 5 in (1, 2) then now() - interval '1 day' end
  from perf_listings l
  cross join lateral (
    select ar.id, ar.centroid from ref.areas ar where ar.is_active
     order by md5(l.id::text || ar.id::text) limit 1
  ) a
  cross join lateral (
    select extensions.st_project(
             a.centroid::extensions.geography,
             ((l.k * 101) % 3000)::double precision,
             radians(((l.k * 47) % 360)::double precision)
           )::extensions.geography as g
  ) loc;

insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule,
                                  pets_allowed, smoking_allowed, gender_rule)
select l.id, true,
       (array['any','any','veg_only','eggetarian_ok'])[1 + l.k % 4]::public.food_rule,
       (array['allowed','day_only','not_allowed'])[1 + l.k % 3]::public.guests_rule,
       l.k % 2 = 0,
       l.k % 3 = 0,
       (case when l.category = 'women_only' or l.k % 7 = 0 then 'female_only'
             when l.k % 11 = 0 then 'male_only'
             else 'any' end)::public.gender_preference
  from perf_listings l;

insert into public.listing_costs (listing_id, maintenance_inr, electricity_estimate_inr, wifi_inr)
select l.id, 1500, 1200, 600
  from perf_listings l;

-- 300,000 earlier swipes by the first 6,000 seekers (50 each): people and rooms, likes and passes.
insert into public.swipes (swiper_id, target_id, listing_id, action, created_at)
select s.swiper, t.id, null,
       (case when (s.n + i) % 3 = 0 then 'like' else 'pass' end)::public.swipe_action,
       now() - ((i % 40) * interval '1 day')
  from (select id as swiper, n from perf_profiles where intent <> 'have_room' order by n limit 6000) s
  cross join generate_series(1, 50) i
  join perf_profiles t on t.n = 1 + ((s.n * 7 + i * 977) % 50000)
 where t.id <> s.swiper
on conflict do nothing;

commit;

analyze auth.users;
analyze public.profiles;
analyze public.preferences;
analyze public.lifestyle;
analyze public.preference_areas;
analyze public.commute_zones;
analyze public.listings;
analyze public.listing_rules;
analyze public.listing_costs;
analyze public.swipes;
