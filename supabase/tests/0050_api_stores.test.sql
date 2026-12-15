-- pgTAP: 0050 (T1.7): the API's shared stores are API-only; buckets are 32-byte hashes; a stored
-- response is complete or absent; a member's keys go with the account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

select ok(
  not has_table_privilege('authenticated', 'private.rate_limits', 'select')
  and not has_table_privilege('anon', 'private.rate_limits', 'insert')
  and not has_table_privilege('authenticated', 'private.idempotency_keys', 'select')
  and not has_table_privilege('anon', 'private.idempotency_keys', 'insert'),
  'clients can neither read nor write the API stores'
);

select throws_ok(
  $$insert into private.rate_limits (bucket, window_start, window_end)
    values ('\x00'::bytea, now(), now() + interval '1 minute')$$,
  '23514', null, 'a bucket is a 32-byte hash, never a name'
);
select lives_ok(
  $$insert into private.rate_limits (bucket, window_start, window_end)
    values (decode(repeat('ab', 32), 'hex'), now(), now() + interval '1 minute')$$,
  'a hashed bucket counts'
);

insert into auth.users (id, aud, role, phone)
values ('00000000-0000-4000-8000-000000005001', 'authenticated', 'authenticated', '919800005001');

select throws_ok(
  $$insert into private.idempotency_keys (user_id, key, request_hash, status_code)
    values ('00000000-0000-4000-8000-000000005001', gen_random_uuid(), repeat('a', 64), 201)$$,
  '23514', null, 'a stored response has its body'
);
select throws_ok(
  $$insert into private.idempotency_keys (user_id, key, request_hash, status_code, body_enc)
    values ('00000000-0000-4000-8000-000000005001', gen_random_uuid(), repeat('a', 64), 503, '\x01')$$,
  '23514', null, 'a server error is never stored for replay'
);

insert into private.idempotency_keys (user_id, key, request_hash)
values ('00000000-0000-4000-8000-000000005001', gen_random_uuid(), repeat('a', 64));
delete from auth.users where id = '00000000-0000-4000-8000-000000005001';
select is(
  (select count(*)::int from private.idempotency_keys
    where user_id = '00000000-0000-4000-8000-000000005001'),
  0,
  'a member''s keys go with the account'
);

select * from finish();
rollback;
