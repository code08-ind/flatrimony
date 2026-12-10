-- pgTAP: 0036–0037 (FR-PRIV-04, FR-AUTH-03): hide_age defaults off; phone-change grants are
-- API-only, one per account, and need an expiry after they were made.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select col_default_is('public', 'profiles', 'hide_age', 'false', 'a member shows their age unless they hide it');

select ok(
  not has_table_privilege('anon', 'private.phone_change_grants', 'select')
  and not has_table_privilege('authenticated', 'private.phone_change_grants', 'select')
  and not has_table_privilege('anon', 'private.phone_change_grants', 'insert')
  and not has_table_privilege('authenticated', 'private.phone_change_grants', 'insert'),
  'clients can neither read nor write phone-change grants'
);

insert into auth.users (id, aud, role, phone)
values ('00000000-0000-4000-8000-000000003701', 'authenticated', 'authenticated', '919800003701');

select lives_ok(
  $$insert into private.phone_change_grants (user_id, new_phone_hash, expires_at)
    values ('00000000-0000-4000-8000-000000003701', decode(repeat('ab', 32), 'hex'), now() + interval '10 minutes')$$,
  'a grant for ten minutes'
);
select throws_ok(
  $$insert into private.phone_change_grants (user_id, new_phone_hash, expires_at)
    values ('00000000-0000-4000-8000-000000003701', decode(repeat('cd', 32), 'hex'), now() + interval '10 minutes')$$,
  '23505', null, 'one grant per account'
);
delete from private.phone_change_grants;
select throws_ok(
  $$insert into private.phone_change_grants (user_id, new_phone_hash, expires_at)
    values ('00000000-0000-4000-8000-000000003701', decode(repeat('ab', 32), 'hex'), now() - interval '1 minute')$$,
  '23514', null, 'a grant expires after it was made'
);

select * from finish();
rollback;
