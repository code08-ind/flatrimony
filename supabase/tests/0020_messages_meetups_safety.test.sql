-- pgTAP: messages, meet-ups and safety (T5.1, migrations 0020–0021).
begin;
create extension if not exists pgtap with schema extensions;
select plan(62);

-- a1 and b2 are matched (e1); c3 is matched with b2 (e2); a1 is in neither of c3's.
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000020a1', 'authenticated', 'authenticated', '919600002001'),
  ('00000000-0000-4000-8000-0000000020b2', 'authenticated', 'authenticated', '919600002002'),
  ('00000000-0000-4000-8000-0000000020c3', 'authenticated', 'authenticated', '919600002003');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000020a1', 'Asha', 'need_room'),
  ('00000000-0000-4000-8000-0000000020b2', 'Meera', 'need_room'),
  ('00000000-0000-4000-8000-0000000020c3', 'Riya', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1',
   '00000000-0000-4000-8000-0000000020b2', 'person', 80, '{}'),
  ('00000000-0000-4000-8000-0000000020e2', '00000000-0000-4000-8000-0000000020b2',
   '00000000-0000-4000-8000-0000000020c3', 'person', 70, '{}');

-- Messages ---------------------------------------------------------------------
select lives_ok($$insert into public.messages (id, match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020f1', '00000000-0000-4000-8000-0000000020e1',
          '00000000-0000-4000-8000-0000000020a1', 'Hi Meera!', gen_random_uuid())$$,
  '1. a member writes in their match''s chat');
select is((select status::text from public.matches where id = '00000000-0000-4000-8000-0000000020e1'),
  'chatting', '2. the first text message makes the match "chatting"');
select ok((select last_message_at is not null from public.matches
            where id = '00000000-0000-4000-8000-0000000020e1'), '3. and sets its last message time');
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020c3', 'Hello', gen_random_uuid())$$,
  '23514', 'not_match_member', '4. an outsider cannot write in it');
select throws_ok($$insert into public.messages (match_id, sender_id, kind, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', 'system', 'x', gen_random_uuid())$$,
  '23514', 'message_sender', '5. a member cannot send a system message');
select throws_ok($$insert into public.messages (match_id, kind, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', 'text', 'x', gen_random_uuid())$$,
  '23514', 'message_sender', '6. a text message has a sender');
select lives_ok($$insert into public.messages (match_id, kind, metadata, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', 'system', '{"event": "matched"}', gen_random_uuid())$$,
  '7. a system message has none');
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', '   ', gen_random_uuid())$$,
  '23514', null, '8. a text message is not blank');
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1',
          chr(9) || chr(10) || chr(160) || chr(8203) || chr(12288), gen_random_uuid())$$,
  '23514', null, '8b. nor only line breaks, tabs and invisible characters');
select lives_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1',
          chr(10) || '🙂' || chr(10), gen_random_uuid())$$,
  '8c. an emoji is something to say');
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', repeat('a', 2001), gen_random_uuid())$$,
  '23514', null, '9. at most 2,000 characters (FR-CHAT-02)');
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  select match_id, sender_id, 'again', client_id from public.messages where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23505', null, '10. a retried send (same client id) is one message');
select throws_ok($$update public.messages set read_at = now() where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23514', null, '11. a message is read only after it was delivered');
select lives_ok($$update public.messages set delivered_at = now(), read_at = now()
  where id = '00000000-0000-4000-8000-0000000020f1'$$, '12. delivered, then read');
select throws_ok($$update public.messages set read_at = null where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23514', 'message_receipt', '12b. a receipt is never taken back');
select throws_ok($$update public.messages set sender_id = '00000000-0000-4000-8000-0000000020b2'
  where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23514', 'message_immutable', '13. a message keeps its sender');
select throws_ok($$update public.messages set match_id = '00000000-0000-4000-8000-0000000020e2'
  where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23514', 'message_immutable', '14. and its match');
update public.messages set deleted_at = now() where id = '00000000-0000-4000-8000-0000000020f1';
select is((select row(body, metadata::text)::text from public.messages where id = '00000000-0000-4000-8000-0000000020f1'),
  row(null::text, '{}'::text)::text, '15. deleting leaves a tombstone: the content is wiped');
select throws_ok($$update public.messages set deleted_at = null where id = '00000000-0000-4000-8000-0000000020f1'$$,
  '23514', 'message_immutable', '16. a deleted message stays deleted');
insert into public.messages (id, match_id, sender_id, body, client_id) values
  ('00000000-0000-4000-8000-0000000020f2', '00000000-0000-4000-8000-0000000020e2',
   '00000000-0000-4000-8000-0000000020c3', 'Hi from Riya', gen_random_uuid()),
  ('00000000-0000-4000-8000-0000000020f3', '00000000-0000-4000-8000-0000000020e1',
   '00000000-0000-4000-8000-0000000020b2', 'Hi Asha', gen_random_uuid());

-- Meet-ups ---------------------------------------------------------------------
select lives_ok($$insert into public.meetups (id, match_id, proposed_by, starts_at, place_name, place_location)
  values ('00000000-0000-4000-8000-0000000020d1', '00000000-0000-4000-8000-0000000020e1',
          '00000000-0000-4000-8000-0000000020a1', now() + interval '2 days', 'Cafe at Cyber Hub',
          extensions.st_point(77.0891, 28.4951)::extensions.geography)$$,
  '17. a member proposes a meet-up (FR-MEET-01)');
select throws_ok($$insert into public.meetups (match_id, proposed_by, starts_at, place_name)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020c3', now() + interval '1 day', 'Cafe')$$,
  '23514', 'not_match_member', '18. an outsider cannot');
select throws_ok($$insert into public.meetups (match_id, proposed_by, starts_at, place_name)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', now() + interval '1 day', '')$$,
  '23514', null, '19. a meet-up names its place');
select throws_ok($$update public.meetups set status = 'accepted' where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', null, '20. an answer has its time');
select throws_ok($$update public.meetups set status = 'accepted', responded_at = now(),
    responded_by = '00000000-0000-4000-8000-0000000020a1'
  where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', null, '21a. the proposer does not answer their own proposal');
select lives_ok($$update public.meetups set status = 'accepted', responded_at = now(),
    responded_by = '00000000-0000-4000-8000-0000000020b2'
  where id = '00000000-0000-4000-8000-0000000020d1'$$, '21. the other member accepts');
select throws_ok($$update public.meetups set status = 'proposed', responded_at = null, responded_by = null
  where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', 'meetup_status', '21b. an answered meet-up does not go back to proposed');
select throws_ok($$insert into public.meetups (match_id, proposed_by, starts_at, place_name)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', now() - interval '1 day', 'Cafe')$$,
  '23514', 'meetup_proposal', '21c. a meet-up is proposed for a time ahead');
select throws_ok($$insert into public.meetups (match_id, proposed_by, starts_at, place_name, is_flat_visit, place_location)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020a1', now() + interval '1 day',
          'The flat', true, extensions.st_point(77.0891, 28.4951)::extensions.geography)$$,
  '23514', null, '21d. a flat visit never carries the flat''s exact point (FR-LST-06)');
select throws_ok($$update public.meetups set proposed_by = '00000000-0000-4000-8000-0000000020b2'
  where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', 'meetup_immutable', '22. a meet-up keeps its proposer');
select throws_ok($$update public.meetups set checked_in_by = array['00000000-0000-4000-8000-0000000020c3']::uuid[]
  where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', 'meetup_check_in', '23. only members check in');
select throws_ok($$update public.meetups set checked_in_by =
    array['00000000-0000-4000-8000-0000000020a1', '00000000-0000-4000-8000-0000000020a1']::uuid[]
  where id = '00000000-0000-4000-8000-0000000020d1'$$,
  '23514', 'meetup_check_in', '24. once each');
insert into public.meetups (id, match_id, proposed_by, starts_at, place_name)
  values ('00000000-0000-4000-8000-0000000020d2', '00000000-0000-4000-8000-0000000020e2',
          '00000000-0000-4000-8000-0000000020c3', now() + interval '1 day', 'Metro station');
select throws_ok($$update public.meetups set checked_in_by = array['00000000-0000-4000-8000-0000000020c3']::uuid[]
  where id = '00000000-0000-4000-8000-0000000020d2'$$,
  '23514', 'meetup_check_in', '24b. no check-in before the meet-up is accepted');
select is((select body from private.message_tombstones where message_id = '00000000-0000-4000-8000-0000000020f1'),
  'Hi Meera!', '24c. a deleted message''s text is kept privately for moderation');

-- Trusted contacts ---------------------------------------------------------------
create function pg_temp.contact(owner uuid, name text) returns void language sql as $$
  insert into public.trusted_contacts (user_id, name, phone_enc, phone_last4)
  values (owner, name, decode('01' || repeat('ab', 40), 'hex'), '4321') $$;
select lives_ok($$select pg_temp.contact('00000000-0000-4000-8000-0000000020a1', 'Maa')$$,
  '25. a trusted contact (FR-SAFE-01)');
select pg_temp.contact('00000000-0000-4000-8000-0000000020a1', 'Papa');
select pg_temp.contact('00000000-0000-4000-8000-0000000020a1', 'Didi');
select throws_ok($$select pg_temp.contact('00000000-0000-4000-8000-0000000020a1', 'Bhai')$$,
  '23514', 'trusted_contacts_limit', '26. at most 3');
select throws_ok($$insert into public.trusted_contacts (user_id, name, phone_enc, phone_last4)
  values ('00000000-0000-4000-8000-0000000020b2', 'Maa', '\x2b91'::bytea, '4321')$$,
  '23514', null, '27. the phone is stored encrypted, never plain');
select throws_ok($$insert into public.trusted_contacts (user_id, name, phone_enc, phone_last4)
  values ('00000000-0000-4000-8000-0000000020b2', 'Maa', decode('01' || repeat('ab', 40), 'hex'), '12a4')$$,
  '23514', null, '28. the last four are digits');

-- Safety sessions -------------------------------------------------------------------
select lives_ok($$insert into public.safety_sessions (id, user_id, type, meetup_id, share_token_hash, expires_at)
  values ('00000000-0000-4000-8000-0000000020aa', '00000000-0000-4000-8000-0000000020a1', 'visit',
          '00000000-0000-4000-8000-0000000020d1', extensions.digest('token-1', 'sha256'), now() + interval '3 hours')$$,
  '29. a visit session for the member''s own meet-up (FR-SAFE-02)');
select throws_ok($$insert into public.safety_sessions (user_id, type, meetup_id, share_token_hash, expires_at)
  values ('00000000-0000-4000-8000-0000000020a1', 'visit', '00000000-0000-4000-8000-0000000020d2',
          extensions.digest('token-2', 'sha256'), now() + interval '1 hour')$$,
  '23514', 'not_match_member', '30. never for someone else''s meet-up');
select throws_ok($$insert into public.safety_sessions (user_id, type, share_token_hash, expires_at)
  values ('00000000-0000-4000-8000-0000000020a1', 'sos', extensions.digest('token-3', 'sha256'), now() + interval '4 hours')$$,
  '23514', null, '31. a session lasts at most 3 hours');
select throws_ok($$insert into public.safety_sessions (user_id, type, share_token_hash, expires_at)
  values ('00000000-0000-4000-8000-0000000020a1', 'sos', '\x01'::bytea, now() + interval '1 hour')$$,
  '23514', null, '32. only a SHA-256 of the share token is stored');
select lives_ok($$insert into private.safety_location_points (session_id, recorded_at, location, accuracy_m)
  values ('00000000-0000-4000-8000-0000000020aa', now(), extensions.st_point(77.09, 28.50)::extensions.geography, 12)$$,
  '33. points are recorded during a live session');
update public.safety_sessions set ended_at = now() where id = '00000000-0000-4000-8000-0000000020aa';
select throws_ok($$insert into private.safety_location_points (session_id, recorded_at, location)
  values ('00000000-0000-4000-8000-0000000020aa', now() + interval '1 second', extensions.st_point(77.09, 28.50)::extensions.geography)$$,
  '23514', 'safety_session_over', '34. never after it ended ("I''m safe")');
select throws_ok($$update private.safety_location_points set location = extensions.st_point(77.2, 28.6)::extensions.geography
  where session_id = '00000000-0000-4000-8000-0000000020aa'$$,
  '23514', 'safety_point_immutable', '34b. a recorded point is never changed');
select throws_ok($$update public.safety_sessions set ended_at = null where id = '00000000-0000-4000-8000-0000000020aa'$$,
  '23514', 'safety_session_immutable', '35. an ended session stays ended');

-- What a member sees (RLS) --------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-0000000020a1"}';
select is((select array_agg(body order by created_at) filter (where body is not null) from public.messages),
  array[chr(10) || '🙂' || chr(10), 'Hi Asha'], '36. a member reads their match''s messages, never another match''s');
select is((select count(*)::int from public.messages where deleted_at is not null), 1,
  '37. a deleted message reaches them as a tombstone');
select is((select array_agg(id) from public.meetups),
  array['00000000-0000-4000-8000-0000000020d1']::uuid[], '38. only their matches'' meet-ups');
select throws_ok($$select count(*) from public.trusted_contacts$$, '42501', null,
  '39. trusted contacts stay with the API');
select throws_ok($$select count(*) from public.safety_sessions$$, '42501', null,
  '40. safety sessions stay with the API');
select throws_ok($$select count(*) from private.safety_location_points$$, '42501', null,
  '41. location points are never readable by a client');
select throws_ok($$select count(*) from private.message_tombstones$$, '42501', null,
  '41b. nor what deleted messages said');
reset role;

-- Unmatching ends the chat for both (FR-CHAT-07): the messages stay for moderation, unseen.
update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched',
  closed_by = '00000000-0000-4000-8000-0000000020a1'
 where id = '00000000-0000-4000-8000-0000000020e1';
set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-0000000020b2"}';
select is((select array_agg(body) from public.messages), array['Hi from Riya'],
  '42. after unmatching, that chat is gone for both; the other match''s stays');
select is((select array_agg(id) from public.meetups), array['00000000-0000-4000-8000-0000000020d2']::uuid[],
  '42b. and so are its meet-ups (where and when they meet)');
reset role;
select throws_ok($$insert into public.messages (match_id, sender_id, body, client_id)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020b2', 'Still there?', gen_random_uuid())$$,
  '23514', 'match_closed', '42c. a closed match''s chat takes no new messages');
select throws_ok($$insert into public.meetups (match_id, proposed_by, starts_at, place_name)
  values ('00000000-0000-4000-8000-0000000020e1', '00000000-0000-4000-8000-0000000020b2', now() + interval '1 day', 'Cafe')$$,
  '23514', 'match_closed', '42d. nor new meet-ups');

select ok((select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relname in ('messages', 'meetups', 'trusted_contacts', 'safety_sessions')),
  '43. RLS is on for all four public tables');
select is((select array_agg(tablename::text order by tablename) from pg_publication_tables
           where pubname = 'supabase_realtime'
             and tablename in ('messages', 'meetups', 'trusted_contacts', 'safety_sessions')),
  array['meetups', 'messages'], '44. realtime carries messages and meet-ups, never safety data');

-- 0023: members read messages but not the API's own columns (the scam flag, the client's key).
select ok(has_column_privilege('authenticated', 'public.messages', 'body', 'select'),
  '45. members read a message''s text');
select ok(not has_column_privilege('authenticated', 'public.messages', 'is_flagged', 'select'),
  '46. never whether it was flagged (the sender must not learn which words trip the filter)');
select ok(not has_column_privilege('authenticated', 'public.messages', 'client_id', 'select'),
  '47. nor the sending app''s idempotency key');

-- 0025: deleting an account that answered a meet-up removes it cleanly (the match and its
-- meet-ups go; the trigger lets the cascade's responded_by update through).
select lives_ok($$delete from auth.users where id = '00000000-0000-4000-8000-0000000020b2'$$,
  '48. an account that answered a meet-up can be deleted');

select * from finish();
rollback;
