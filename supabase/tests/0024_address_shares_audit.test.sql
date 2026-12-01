-- pgTAP: address shares and the audit log (T5.4, migration 0024).
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- o1 owns a room; s2 matched for it (room match e1); x3 is matched with o1 as people (e2).
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000024a1', 'authenticated', 'authenticated', '919600002401'),
  ('00000000-0000-4000-8000-0000000024b2', 'authenticated', 'authenticated', '919600002402'),
  ('00000000-0000-4000-8000-0000000024c3', 'authenticated', 'authenticated', '919600002403');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000024a1', 'Meera', 'have_room'),
  ('00000000-0000-4000-8000-0000000024b2', 'Asha', 'need_room'),
  ('00000000-0000-4000-8000-0000000024c3', 'Riya', 'need_room');
insert into public.listings (id, owner_id, title, area_id, location_exact, bhk, room_type, furnishing,
  available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr)
values ('00000000-0000-4000-8000-00000000240f', '00000000-0000-4000-8000-0000000024a1', 'Room near Cyber City',
  (select min(id) from ref.areas), extensions.st_point(77.0891, 28.4951)::extensions.geography,
  3, 'private', 'semi_furnished', '2026-12-15', 3, 2, 18000, 36000);
insert into public.matches (id, user_a, user_b, kind, listing_id, score, breakdown) values
  ('00000000-0000-4000-8000-0000000024e1', '00000000-0000-4000-8000-0000000024a1',
   '00000000-0000-4000-8000-0000000024b2', 'room', '00000000-0000-4000-8000-00000000240f', 80, '{}'),
  ('00000000-0000-4000-8000-0000000024e2', '00000000-0000-4000-8000-0000000024a1',
   '00000000-0000-4000-8000-0000000024c3', 'person', null, 70, '{}');

select lives_ok($$insert into public.address_shares (match_id, listing_id, shared_by)
  values ('00000000-0000-4000-8000-0000000024e1', '00000000-0000-4000-8000-00000000240f',
          '00000000-0000-4000-8000-0000000024a1')$$,
  '1. the owner shares the room''s address with its room match (FR-LST-06)');
select throws_ok($$insert into public.address_shares (match_id, listing_id, shared_by)
  values ('00000000-0000-4000-8000-0000000024e1', '00000000-0000-4000-8000-00000000240f',
          '00000000-0000-4000-8000-0000000024b2')$$,
  '23514', 'address_share_owner', '2. the seeker cannot share it');
select throws_ok($$insert into public.address_shares (match_id, listing_id, shared_by)
  values ('00000000-0000-4000-8000-0000000024e2', '00000000-0000-4000-8000-00000000240f',
          '00000000-0000-4000-8000-0000000024a1')$$,
  '23514', 'address_share_owner', '3. nor the owner with a person match (another room''s chat)');

select lives_ok($$insert into private.audit_log (actor_id, actor_role, action, target_type, target_id)
  values ('00000000-0000-4000-8000-0000000024a1', 'user', 'pii.share.address', 'match',
          '00000000-0000-4000-8000-0000000024e1')$$, '4. a share is audited');
select throws_ok($$update private.audit_log set action = 'pii.share.phone'$$,
  '23514', 'audit_log_append_only', '5. the audit log is never changed');
select throws_ok($$insert into private.audit_log (actor_role, action) values ('user', 'Bad Action')$$,
  '23514', null, '6. actions are dotted lower-case names');
select throws_ok($$insert into private.audit_log (actor_role, action) values ('robot', 'pii.view.address')$$,
  '23514', null, '7. actors are users, staff or the system');

select lives_ok($$insert into public.address_requests (match_id, listing_id, requested_by)
  values ('00000000-0000-4000-8000-0000000024e1', '00000000-0000-4000-8000-00000000240f',
          '00000000-0000-4000-8000-0000000024b2')$$,
  '10. the room match''s seeker asks for the address');
select throws_ok($$update public.address_requests set requested_by = '00000000-0000-4000-8000-0000000024a1'$$,
  '23514', 'address_request_member', '11. the owner never asks for their own room''s address');
select throws_ok($$insert into public.address_requests (match_id, listing_id, requested_by)
  values ('00000000-0000-4000-8000-0000000024e2', '00000000-0000-4000-8000-00000000240f',
          '00000000-0000-4000-8000-0000000024c3')$$,
  '23514', 'address_request_member', '12. nor anyone in another match');
select throws_ok($$delete from private.audit_log$$, '23514', 'audit_log_append_only',
  '13. audit rows are not deleted, even by the table''s owner');
select throws_ok($$truncate private.audit_log$$, '23514', 'audit_log_append_only',
  '14. nor truncated');
set local app.audit_purge = 'on';
select lives_ok($$delete from private.audit_log where actor_id = '00000000-0000-4000-8000-0000000024a1'$$,
  '15. the account purge (with its flag) removes a member''s rows');
reset app.audit_purge;

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-0000000024b2"}';
select throws_ok($$select count(*) from public.address_shares$$, '42501', null,
  '8. address shares stay with the API (it serves the address)');
select throws_ok($$select count(*) from private.audit_log$$, '42501', null,
  '9. the audit log is never readable by a client');
reset role;

select * from finish();
rollback;
