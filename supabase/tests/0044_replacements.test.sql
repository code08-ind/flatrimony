-- pgTAP: 0044 (FR-REPL-01..03): replacement requests are API-only, one open per stay, decided
-- ones carry their time; a member replacing themselves may own a listing, nobody else without a
-- room may.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

select ok(
  not has_table_privilege('authenticated', 'public.replacement_requests', 'select')
  and not has_table_privilege('authenticated', 'public.replacement_approvals', 'select'),
  'clients can neither read nor write replacement requests'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004401', 'authenticated', 'authenticated', '919800004401'),
  ('00000000-0000-4000-8000-000000004402', 'authenticated', 'authenticated', '919800004402');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004401', 'Leaving', 'need_room'),
  ('00000000-0000-4000-8000-000000004402', 'Seeker', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004410', 'active', '2026-10-01', now());
insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
values ('00000000-0000-4000-8000-000000004410', '00000000-0000-4000-8000-000000004401', '2026-10-01', now());

select ok(
  not public.lists_own_room('00000000-0000-4000-8000-000000004401', gen_random_uuid()),
  'without a room or a request, no listing'
);
insert into public.replacement_requests (id, stay_id, leaving_user, move_out_on)
values ('00000000-0000-4000-8000-000000004420', '00000000-0000-4000-8000-000000004410',
        '00000000-0000-4000-8000-000000004401', '2026-12-31');
select ok(
  public.lists_own_room('00000000-0000-4000-8000-000000004401', gen_random_uuid()),
  'a member replacing themselves lists their room'
);
select ok(
  not public.lists_own_room('00000000-0000-4000-8000-000000004402', gen_random_uuid()),
  'someone else still cannot'
);
select throws_ok(
  $$insert into public.replacement_requests (stay_id, leaving_user, move_out_on)
    values ('00000000-0000-4000-8000-000000004410', '00000000-0000-4000-8000-000000004401', '2026-12-30')$$,
  '23505', null, 'one open request per stay'
);
select throws_ok(
  $$update public.replacement_requests set status = 'cancelled' where id = '00000000-0000-4000-8000-000000004420'$$,
  '23514', null, 'a decided request records when'
);

select * from finish();
rollback;
