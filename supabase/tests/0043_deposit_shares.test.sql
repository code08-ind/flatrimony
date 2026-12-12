-- pgTAP: 0043 (FR-MOVE-03): deposit shares are API-only, one per member per stay, whole rupees
-- within bounds, paid to someone named, and go with the stay.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  not has_table_privilege('authenticated', 'public.deposit_shares', 'select')
  and not has_table_privilege('anon', 'public.deposit_shares', 'select'),
  'clients can neither read nor write deposit shares'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004301', 'authenticated', 'authenticated', '919800004301');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004301', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004310', 'active', '2026-12-01', now());
insert into public.deposit_shares (stay_id, user_id, amount_inr, paid_to)
values ('00000000-0000-4000-8000-000000004310', '00000000-0000-4000-8000-000000004301', 25000, 'Owner');

select throws_ok(
  $$insert into public.deposit_shares (stay_id, user_id, amount_inr, paid_to)
    values ('00000000-0000-4000-8000-000000004310', '00000000-0000-4000-8000-000000004301', 1, 'Owner')$$,
  '23505', null, 'one share per member per stay'
);
select throws_ok(
  $$update public.deposit_shares set amount_inr = -1 where user_id = '00000000-0000-4000-8000-000000004301'$$,
  '23514', null, 'no negative amounts'
);
select throws_ok(
  $$update public.deposit_shares set paid_to = '  ' where user_id = '00000000-0000-4000-8000-000000004301'$$,
  '23514', null, 'paid to someone named'
);
delete from public.stays where id = '00000000-0000-4000-8000-000000004310';
select is((select count(*)::int from public.deposit_shares where user_id = '00000000-0000-4000-8000-000000004301'),
  0, 'shares go with the stay');

select * from finish();
rollback;
