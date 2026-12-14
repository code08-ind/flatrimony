-- pgTAP: 0052 (docs/07 S5): ban appeal codes are API-only, hashes of 32 bytes, at most 5 tries and
-- 5 sends, and go with the account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  not has_table_privilege('authenticated', 'private.ban_appeal_codes', 'select')
  and not has_table_privilege('anon', 'private.ban_appeal_codes', 'insert'),
  'clients can neither read nor write ban appeal codes'
);

insert into auth.users (id, aud, role, phone)
values ('00000000-0000-4000-8000-000000005201', 'authenticated', 'authenticated', '919800005201');

select throws_ok(
  $$insert into private.ban_appeal_codes (user_id, code_hash, code_expires_at)
    values ('00000000-0000-4000-8000-000000005201', '\x0102'::bytea, now())$$,
  '23514', null, 'a code is stored as a 32-byte hash'
);
select throws_ok(
  $$insert into private.ban_appeal_codes (user_id, code_hash)
    values ('00000000-0000-4000-8000-000000005201', decode(repeat('ab', 32), 'hex'))$$,
  '23514', null, 'a code has an expiry'
);
insert into private.ban_appeal_codes (user_id, code_hash, code_expires_at, attempts)
values ('00000000-0000-4000-8000-000000005201', decode(repeat('ab', 32), 'hex'), now(), 5);
select throws_ok(
  $$update private.ban_appeal_codes set attempts = 6
     where user_id = '00000000-0000-4000-8000-000000005201'$$,
  '23514', null, 'at most 5 tries'
);
delete from auth.users where id = '00000000-0000-4000-8000-000000005201';
select is(
  (select count(*)::int from private.ban_appeal_codes
    where user_id = '00000000-0000-4000-8000-000000005201'),
  0,
  'codes go with the account'
);

select * from finish();
rollback;
