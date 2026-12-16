-- pgTAP: 0057 (T5.4 follow-up): a room shown in a person match is the owner's own live room, once,
-- for the other member's gender; its address then follows the room match's rule.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

select ok(
  not has_table_privilege('authenticated', 'public.match_rooms', 'select'),
  'clients cannot read shown rooms'
);

-- Owner Ravi (male), Asha (female), Karan (male); Ravi has a women-only room and an any room.
set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000057a1', 'authenticated', 'authenticated', '919800005701'),
  ('00000000-0000-4000-8000-0000000057a2', 'authenticated', 'authenticated', '919800005702'),
  ('00000000-0000-4000-8000-0000000057a3', 'authenticated', 'authenticated', '919800005703');
insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender) values
  ('00000000-0000-4000-8000-0000000057a1', 'Ravi', 'have_room', true, 'male'),
  ('00000000-0000-4000-8000-0000000057a2', 'Asha', 'need_room', true, 'female'),
  ('00000000-0000-4000-8000-0000000057a3', 'Karan', 'need_room', true, 'male');
insert into public.listings (id, owner_id, title, area_id, location_exact, bhk, room_type, furnishing,
  available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr, status,
  published_at, expires_at)
values
  ('00000000-0000-4000-8000-0000000057b1', '00000000-0000-4000-8000-0000000057a1', 'Room near Cyber City',
   (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
   3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000, 'active', now(), now() + interval '7 days'),
  ('00000000-0000-4000-8000-0000000057b2', '00000000-0000-4000-8000-0000000057a1', 'Women only room in Sector 62',
   (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
   3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000, 'active', now(), now() + interval '7 days'),
  ('00000000-0000-4000-8000-0000000057b3', '00000000-0000-4000-8000-0000000057a1', 'Paused room near metro',
   (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
   3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000, 'paused', now(), now() + interval '7 days');
insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed,
  smoking_allowed, gender_rule) values
  ('00000000-0000-4000-8000-0000000057b1', true, 'any', 'allowed', false, false, 'any'),
  ('00000000-0000-4000-8000-0000000057b2', true, 'any', 'allowed', false, false, 'female_only'),
  ('00000000-0000-4000-8000-0000000057b3', true, 'any', 'allowed', false, false, 'any');
-- Person matches: Ravi–Karan and Ravi–Asha (user_a < user_b); a room match Ravi–Asha.
insert into public.matches (id, user_a, user_b, kind, score, breakdown, status) values
  ('00000000-0000-4000-8000-0000000057c1', '00000000-0000-4000-8000-0000000057a1',
   '00000000-0000-4000-8000-0000000057a3', 'person', 80, '{}', 'chatting'),
  ('00000000-0000-4000-8000-0000000057c2', '00000000-0000-4000-8000-0000000057a1',
   '00000000-0000-4000-8000-0000000057a2', 'person', 80, '{}', 'chatting');
insert into public.matches (id, user_a, user_b, kind, listing_id, score, breakdown, status) values
  ('00000000-0000-4000-8000-0000000057c3', '00000000-0000-4000-8000-0000000057a1',
   '00000000-0000-4000-8000-0000000057a2', 'room', '00000000-0000-4000-8000-0000000057b1', 80, '{}', 'chatting');
set local session_replication_role = origin;

select throws_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c1', '00000000-0000-4000-8000-0000000057b2',
     '00000000-0000-4000-8000-0000000057a1')$$,
  '23514', null, 'a women-only room is never shown to a man'
);
select throws_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c1', '00000000-0000-4000-8000-0000000057b3',
     '00000000-0000-4000-8000-0000000057a1')$$,
  '23514', null, 'only a live room'
);
select throws_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c1', '00000000-0000-4000-8000-0000000057b1',
     '00000000-0000-4000-8000-0000000057a3')$$,
  '23514', null, 'only the room''s owner shows it'
);
select throws_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c3', '00000000-0000-4000-8000-0000000057b1',
     '00000000-0000-4000-8000-0000000057a1')$$,
  '23514', null, 'only in a person match (a room match already has its room)'
);
select lives_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c2', '00000000-0000-4000-8000-0000000057b2',
     '00000000-0000-4000-8000-0000000057a1')$$,
  'the owner shows a women-only room to a verified woman'
);
select throws_ok(
  $$insert into public.match_rooms (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c2', '00000000-0000-4000-8000-0000000057b1',
     '00000000-0000-4000-8000-0000000057a1')$$,
  '23505', null, 'one room per person match'
);
select throws_ok(
  $$update public.match_rooms set listing_id = '00000000-0000-4000-8000-0000000057b1'
     where match_id = '00000000-0000-4000-8000-0000000057c2'$$,
  '23514', null, 'a shown room cannot be swapped'
);

-- The address of the shown room: Asha asks, Ravi shares; not for another room, never the owner asking.
select lives_ok(
  $$insert into public.address_requests (match_id, listing_id, requested_by) values
    ('00000000-0000-4000-8000-0000000057c2', '00000000-0000-4000-8000-0000000057b2',
     '00000000-0000-4000-8000-0000000057a2');
    insert into public.address_shares (match_id, listing_id, shared_by) values
    ('00000000-0000-4000-8000-0000000057c2', '00000000-0000-4000-8000-0000000057b2',
     '00000000-0000-4000-8000-0000000057a1')$$,
  'the shown room''s address is asked for and shared as in a room match'
);
select throws_ok(
  $$insert into public.address_requests (match_id, listing_id, requested_by) values
    ('00000000-0000-4000-8000-0000000057c1', '00000000-0000-4000-8000-0000000057b1',
     '00000000-0000-4000-8000-0000000057a3')$$,
  '23514', null, 'no address in a person match without a shown room'
);
select throws_ok(
  $$insert into public.address_requests (match_id, listing_id, requested_by) values
    ('00000000-0000-4000-8000-0000000057c3', '00000000-0000-4000-8000-0000000057b1',
     '00000000-0000-4000-8000-0000000057a1')$$,
  '23514', null, 'the owner never asks for their own room''s address'
);

select * from finish();
rollback;
