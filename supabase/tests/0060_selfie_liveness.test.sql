-- pgTAP: 0060 (FR-VER-04): the selfie badge needs a verified selfie check; the new failure codes.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000006001', 'authenticated', 'authenticated', '919800006001');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000006001', 'A', 'need_room');
set local session_replication_role = origin;

select throws_ok(
  $$update public.profiles set has_selfie_badge = true where id = '00000000-0000-4000-8000-000000006001';
    set constraints all immediate$$,
  '23514', null, 'no badge without a verified selfie check'
);

select lives_ok(
  $$insert into public.verifications (user_id, type, status, provider, provider_ref, failure_code, completed_at)
    values ('00000000-0000-4000-8000-000000006001', 'selfie', 'failed', 'mock_liveness', 'mock_x', 'not_live', now())$$,
  'a selfie check can fail as not live'
);

select lives_ok(
  $$insert into public.verifications (user_id, type, status, provider, provider_ref, completed_at)
    values ('00000000-0000-4000-8000-000000006001', 'selfie', 'verified', 'mock_liveness', 'mock_y', now());
    update public.profiles set has_selfie_badge = true where id = '00000000-0000-4000-8000-000000006001';
    set constraints all immediate$$,
  'a verified selfie check backs the badge'
);

select throws_ok(
  $$delete from public.verifications
     where user_id = '00000000-0000-4000-8000-000000006001' and type = 'selfie' and status = 'verified';
    set constraints all immediate$$,
  '23514', null, 'the verified check cannot go while the badge stays'
);

select * from finish();
rollback;
