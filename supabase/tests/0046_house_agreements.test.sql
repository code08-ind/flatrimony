-- pgTAP: 0046 (FR-HOME-04): house agreements are API-only, versioned per stay, signed only by the
-- stay's members, and go with the stay; a purged proposer leaves the agreement in place.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(
  not has_table_privilege('authenticated', 'public.house_agreements', 'select')
  and not has_table_privilege('anon', 'public.house_agreements', 'select')
  and not has_table_privilege('authenticated', 'public.agreement_signatures', 'insert'),
  'clients can neither read nor write agreements or signatures'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004601', 'authenticated', 'authenticated', '919800004601'),
  ('00000000-0000-4000-8000-000000004602', 'authenticated', 'authenticated', '919800004602');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004601', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000004602', 'Stranger', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004610', 'active', '2026-12-01', now());
insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
values ('00000000-0000-4000-8000-000000004610', '00000000-0000-4000-8000-000000004601', '2026-12-01', now());
insert into public.house_agreements (id, stay_id, version, terms, created_by)
values ('00000000-0000-4000-8000-000000004620', '00000000-0000-4000-8000-000000004610', 1,
        '{"noticeDays": 30}', '00000000-0000-4000-8000-000000004601');

select throws_ok(
  $$insert into public.house_agreements (stay_id, version, terms)
    values ('00000000-0000-4000-8000-000000004610', 1, '{}')$$,
  '23505', null, 'one agreement per version per stay'
);
select throws_ok(
  $$insert into public.house_agreements (stay_id, version, terms)
    values ('00000000-0000-4000-8000-000000004610', 0, '{}')$$,
  '23514', null, 'versions start at 1'
);
select throws_ok(
  $$insert into public.house_agreements (stay_id, version, terms)
    values ('00000000-0000-4000-8000-000000004610', 2, '[]')$$,
  '23514', null, 'terms are an object'
);
select lives_ok(
  $$insert into public.agreement_signatures (agreement_id, user_id)
    values ('00000000-0000-4000-8000-000000004620', '00000000-0000-4000-8000-000000004601')$$,
  'a member signs'
);
select throws_ok(
  $$insert into public.agreement_signatures (agreement_id, user_id)
    values ('00000000-0000-4000-8000-000000004620', '00000000-0000-4000-8000-000000004602')$$,
  '23514', null, 'someone outside the stay cannot sign'
);

-- The proposer's account is purged: the agreement stays, unattributed.
delete from public.stay_members where user_id = '00000000-0000-4000-8000-000000004601';
delete from public.profiles where id = '00000000-0000-4000-8000-000000004601';
select is((select created_by from public.house_agreements
            where id = '00000000-0000-4000-8000-000000004620'), null,
  'a purged proposer leaves the agreement, unattributed');

delete from public.stays where id = '00000000-0000-4000-8000-000000004610';
select is((select count(*)::int from public.house_agreements
            where stay_id = '00000000-0000-4000-8000-000000004610'), 0,
  'agreements go with the stay');

select * from finish();
rollback;
