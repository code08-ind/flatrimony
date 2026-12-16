-- pgTAP: 0055 (T1.14 media.process for listings): a listing photo names its listing, its keys are
-- in the listing's folder, it fills one of 12 slots; a profile photo keeps its 6; rows go with the
-- listing.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005501', 'authenticated', 'authenticated', '919800005501');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005501', 'O', 'have_room');
insert into public.listings (id, owner_id, title, area_id, location_exact, bhk, room_type, furnishing,
  available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr)
values ('00000000-0000-4000-8000-000000005510', '00000000-0000-4000-8000-000000005501', 'Room near Cyber City',
  (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
  3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000);
set local session_replication_role = origin;

select lives_ok(
  $$insert into private.media_uploads (id, user_id, listing_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005520', '00000000-0000-4000-8000-000000005501',
            '00000000-0000-4000-8000-000000005510', 'listing_photo',
            '00000000-0000-4000-8000-000000005510/uploads/00000000-0000-4000-8000-000000005521',
            '00000000-0000-4000-8000-000000005510/00000000-0000-4000-8000-000000005522.webp', 11)$$,
  'a listing photo in the listing''s folder may take the 12th slot'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, listing_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005501', '00000000-0000-4000-8000-000000005510',
            'listing_photo',
            '00000000-0000-4000-8000-000000005501/uploads/00000000-0000-4000-8000-000000005531',
            '00000000-0000-4000-8000-000000005510/00000000-0000-4000-8000-000000005532.webp', 0)$$,
  '23514', null, 'a listing photo''s upload lives in the listing''s folder, not the member''s'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005501', 'listing_photo',
            '00000000-0000-4000-8000-000000005510/uploads/00000000-0000-4000-8000-000000005541',
            '00000000-0000-4000-8000-000000005510/00000000-0000-4000-8000-000000005542.webp', 0)$$,
  '23514', null, 'a listing photo names its listing'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005501', 'profile_photo',
            '00000000-0000-4000-8000-000000005501/uploads/00000000-0000-4000-8000-000000005551',
            '00000000-0000-4000-8000-000000005501/00000000-0000-4000-8000-000000005552.webp', 6)$$,
  '23514', null, 'a profile photo still has 6 slots'
);

update private.media_uploads set status = 'failed', error_code = 'listing_unavailable', finished_at = now()
 where id = '00000000-0000-4000-8000-000000005520';
select is(
  (select error_code from private.media_uploads where id = '00000000-0000-4000-8000-000000005520'),
  'listing_unavailable', 'a photo whose listing went away says so'
);

delete from public.listings where id = '00000000-0000-4000-8000-000000005510';
select is(
  (select count(*)::int from private.media_uploads
    where listing_id = '00000000-0000-4000-8000-000000005510'),
  0, 'uploads go with the listing'
);

select * from finish();
rollback;
