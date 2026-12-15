-- pgTAP: 0053 (FR-CHAT-10): the home chat is API-only; a message has visible text, one per client
-- id in a stay; it goes with the stay, and stays (without its sender) when the account goes.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  not has_table_privilege('authenticated', 'public.stay_messages', 'select')
  and not has_table_privilege('anon', 'public.stay_messages', 'insert'),
  'clients can neither read nor write the home chat'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005301', 'authenticated', 'authenticated', '919800005301');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005301', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000005310', 'active', '2026-12-01', now());

select throws_ok(
  $$insert into public.stay_messages (stay_id, sender_id, body, client_id)
    values ('00000000-0000-4000-8000-000000005310', '00000000-0000-4000-8000-000000005301',
            E'\u200b ', gen_random_uuid())$$,
  '23514', null, 'a message has something visible to read'
);

insert into public.stay_messages (stay_id, sender_id, body, client_id)
values ('00000000-0000-4000-8000-000000005310', '00000000-0000-4000-8000-000000005301', 'Hello',
        '00000000-0000-4000-8000-000000005399');
select throws_ok(
  $$insert into public.stay_messages (stay_id, sender_id, body, client_id)
    values ('00000000-0000-4000-8000-000000005310', '00000000-0000-4000-8000-000000005301', 'Again',
            '00000000-0000-4000-8000-000000005399')$$,
  '23505', null, 'one message per client id in a stay'
);

delete from public.profiles where id = '00000000-0000-4000-8000-000000005301';
select is(
  (select sender_id from public.stay_messages where stay_id = '00000000-0000-4000-8000-000000005310'),
  null,
  'a deleted account leaves its messages without a sender'
);
delete from public.stays where id = '00000000-0000-4000-8000-000000005310';
select is(
  (select count(*)::int from public.stay_messages
    where stay_id = '00000000-0000-4000-8000-000000005310'),
  0,
  'the chat goes with the stay'
);

select * from finish();
rollback;
