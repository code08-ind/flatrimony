-- pgTAP: 0051 (T4.5): card impressions are API-only, once per viewer, never one's own, and go with
-- either member's account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  not has_table_privilege('authenticated', 'private.card_impressions', 'select')
  and not has_table_privilege('anon', 'private.card_impressions', 'insert'),
  'clients can neither read nor write card impressions'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005101', 'authenticated', 'authenticated', '919800005101'),
  ('00000000-0000-4000-8000-000000005102', 'authenticated', 'authenticated', '919800005102');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005101', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000005102', 'B', 'need_room');
set local session_replication_role = origin;

insert into private.card_impressions (target_id, viewer_id)
values ('00000000-0000-4000-8000-000000005101', '00000000-0000-4000-8000-000000005102');
select throws_ok(
  $$insert into private.card_impressions (target_id, viewer_id)
    values ('00000000-0000-4000-8000-000000005101', '00000000-0000-4000-8000-000000005102')$$,
  '23505', null, 'a viewer counts once per card'
);
select throws_ok(
  $$insert into private.card_impressions (target_id, viewer_id)
    values ('00000000-0000-4000-8000-000000005101', '00000000-0000-4000-8000-000000005101')$$,
  '23514', null, 'nobody counts as seeing their own card'
);

delete from public.profiles where id = '00000000-0000-4000-8000-000000005102';
select is(
  (select count(*)::int from private.card_impressions
    where target_id = '00000000-0000-4000-8000-000000005101'),
  0,
  'a viewer''s impressions go with their account'
);
insert into public.profiles (id, display_name, intent)
values ('00000000-0000-4000-8000-000000005102', 'B', 'need_room');
insert into private.card_impressions (target_id, viewer_id)
values ('00000000-0000-4000-8000-000000005101', '00000000-0000-4000-8000-000000005102');
delete from public.profiles where id = '00000000-0000-4000-8000-000000005101';
select is(
  (select count(*)::int from private.card_impressions
    where viewer_id = '00000000-0000-4000-8000-000000005102'),
  0,
  'a card''s impressions go with its owner''s account'
);

select * from finish();
rollback;
