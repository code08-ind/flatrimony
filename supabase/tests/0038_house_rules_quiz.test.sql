-- pgTAP: 0038 (FR-CHAT-09): house-rules quiz answers are API-only, one row per member per match,
-- a JSON object, and go with the match.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

select ok(
  not has_table_privilege('anon', 'private.house_rules_answers', 'select')
  and not has_table_privilege('authenticated', 'private.house_rules_answers', 'select')
  and not has_table_privilege('authenticated', 'private.house_rules_answers', 'insert'),
  'clients can neither read nor write quiz answers'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000003801', 'authenticated', 'authenticated', '919800003801'),
  ('00000000-0000-4000-8000-000000003802', 'authenticated', 'authenticated', '919800003802');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000003801', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000003802', 'B', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-000000003810', '00000000-0000-4000-8000-000000003801', '00000000-0000-4000-8000-000000003802', 'person', 80, '{}');
set local session_replication_role = origin;

insert into private.house_rules_answers (match_id, user_id, answers)
values ('00000000-0000-4000-8000-000000003810', '00000000-0000-4000-8000-000000003801', '{"guests":"any_time"}');
select throws_ok(
  $$insert into private.house_rules_answers (match_id, user_id, answers)
    values ('00000000-0000-4000-8000-000000003810', '00000000-0000-4000-8000-000000003801', '{"guests":"never_overnight"}')$$,
  '23505', null, 'one row per member per match'
);
select throws_ok(
  $$insert into private.house_rules_answers (match_id, user_id, answers)
    values ('00000000-0000-4000-8000-000000003810', '00000000-0000-4000-8000-000000003802', '["any_time"]')$$,
  '23514', null, 'the answers are a JSON object'
);
delete from public.matches where id = '00000000-0000-4000-8000-000000003810';
select is(
  (select count(*)::int from private.house_rules_answers where match_id = '00000000-0000-4000-8000-000000003810'),
  0, 'the answers go with the match'
);

select * from finish();
rollback;
