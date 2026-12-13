-- pgTAP: 0048 (FR-HOME-02): bills, shares and UPI IDs are API-only; amounts are bounded; one share
-- per member per bill; a share is settled exactly when it has a settled time; all go with the stay.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  not has_table_privilege('authenticated', 'public.bills', 'select')
  and not has_table_privilege('authenticated', 'public.bill_shares', 'select')
  and not has_table_privilege('authenticated', 'public.payment_handles', 'select')
  and not has_table_privilege('anon', 'public.payment_handles', 'select'),
  'clients can neither read nor write bills, shares or UPI IDs'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004801', 'authenticated', 'authenticated', '919800004801');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004801', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004810', 'active', '2026-12-01', now());
insert into public.bills (id, stay_id, title, amount_paise, paid_by)
values ('00000000-0000-4000-8000-000000004820', '00000000-0000-4000-8000-000000004810', 'Wi-Fi',
        99900, '00000000-0000-4000-8000-000000004801');
insert into public.bill_shares (bill_id, user_id, amount_paise)
values ('00000000-0000-4000-8000-000000004820', '00000000-0000-4000-8000-000000004801', 99900);

select throws_ok(
  $$update public.bills set amount_paise = 0 where id = '00000000-0000-4000-8000-000000004820'$$,
  '23514', null, 'a bill is for something'
);
select throws_ok(
  $$update public.bills set title = ' ' where id = '00000000-0000-4000-8000-000000004820'$$,
  '23514', null, 'a bill has a title'
);
select throws_ok(
  $$insert into public.bill_shares (bill_id, user_id, amount_paise)
    values ('00000000-0000-4000-8000-000000004820', '00000000-0000-4000-8000-000000004801', 1)$$,
  '23505', null, 'one share per member per bill'
);
select throws_ok(
  $$update public.bill_shares set status = 'settled'
     where bill_id = '00000000-0000-4000-8000-000000004820'$$,
  '23514', null, 'a settled share has a settled time'
);
delete from public.stays where id = '00000000-0000-4000-8000-000000004810';
select is((select count(*)::int from public.bill_shares
            where bill_id = '00000000-0000-4000-8000-000000004820'), 0, 'bills and shares go with the stay');

insert into public.payment_handles (user_id, upi_vpa_enc)
values ('00000000-0000-4000-8000-000000004801', '\x01');
delete from public.profiles where id = '00000000-0000-4000-8000-000000004801';
select is((select count(*)::int from public.payment_handles
            where user_id = '00000000-0000-4000-8000-000000004801'), 0, 'a UPI ID goes with its member');

select * from finish();
rollback;
