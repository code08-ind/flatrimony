-- pgTAP: 0056 (T3.8 follow-up): the band search finds exactly the photos within 6 bits that a full
-- comparison finds, on random hashes plus near copies at 0 to 8 bits; the bands follow the hash.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

-- 2,000 random hashes, and for 300 of them copies with 0..8 random bits flipped.
create temp table h (id serial primary key, phash bit(64));
insert into h (phash)
select ('x' || lpad(to_hex((random() * 4294967295)::bigint), 8, '0')
             || lpad(to_hex((random() * 4294967295)::bigint), 8, '0'))::bit(64)
  from generate_series(1, 2000);
insert into h (phash)
select (select h.phash # coalesce(
          (select bit_or((b'1'::bit(64) >> f)) from (
             select (random() * 63)::int as f from generate_series(1, flips)) x),
          b'0'::bit(64))
          from h where h.id = src)
  from (select (random() * 1999)::int + 1 as src, (random() * 8)::int as flips
          from generate_series(1, 300)) s;

create temp table hb as
select id, phash,
       (substring(phash from 1 for 16))::bit(16)::integer as b0,
       (substring(phash from 17 for 16))::bit(16)::integer as b1,
       (substring(phash from 33 for 16))::bit(16)::integer as b2,
       (substring(phash from 49 for 16))::bit(16)::integer as b3
  from h;

select is(
  (select count(*)::int from (
     select a.id, b.id from hb a join hb b on b.id > a.id and bit_count(a.phash # b.phash) <= 6
     except
     select a.id, b.id from hb a join hb b on b.id > a.id
        and (b.b0 = any(private.phash_band_near(a.b0)) or b.b1 = any(private.phash_band_near(a.b1))
          or b.b2 = any(private.phash_band_near(a.b2)) or b.b3 = any(private.phash_band_near(a.b3)))
        and bit_count(a.phash # b.phash) <= 6) missed),
  0, 'the band search misses no pair within 6 bits'
);

select ok(
  (select count(*) from hb a join hb b on b.id > a.id and bit_count(a.phash # b.phash) <= 6) >= 100,
  'the sample really has near copies to find'
);

select is(
  cardinality(private.phash_band_near(0)), 17, 'a band and its 16 one-bit variants'
);

-- The generated bands follow the stored hash.
set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005601', 'authenticated', 'authenticated', '919800005601');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005601', 'O', 'have_room');
insert into public.listings (id, owner_id, title, area_id, location_exact, bhk, room_type, furnishing,
  available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr)
values ('00000000-0000-4000-8000-000000005610', '00000000-0000-4000-8000-000000005601', 'Room near Cyber City',
  (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
  3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000);
insert into public.listing_media (id, listing_id, kind, storage_bucket, storage_key, sha256, phash, position)
values ('00000000-0000-4000-8000-000000005620', '00000000-0000-4000-8000-000000005610', 'photo',
  'listing-photos', '00000000-0000-4000-8000-000000005610/00000000-0000-4000-8000-000000005621.webp',
  extensions.digest('a', 'sha256'),
  x'ffff0000000100008000ffff'::bit(96)::bit(64), 0);
set local session_replication_role = origin;
select row_eq(
  $$select phash_b0, phash_b1, phash_b2, phash_b3 from public.listing_media
     where id = '00000000-0000-4000-8000-000000005620'$$,
  row(65535, 0, 1, 0), 'the bands are the hash''s four 16-bit parts'
);

select ok(
  not has_function_privilege('authenticated', 'private.phash_band_near(integer)', 'execute'),
  'clients cannot call the helper'
);

select * from finish();
rollback;
