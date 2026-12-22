-- pgTAP: 0064 (T16.1): the code channel choice is API-only and holds a hash, never a number.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  not has_table_privilege('authenticated', 'private.otp_channel_prefs', 'select')
  and not has_table_privilege('anon', 'private.otp_channel_prefs', 'select')
  and not has_table_privilege('authenticated', 'private.otp_channel_prefs', 'insert')
  and not has_table_privilege('anon', 'private.otp_channel_prefs', 'insert'),
  'clients can neither read nor write the choices'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'private.otp_channel_prefs'::regclass),
  'row level security is on'
);
select throws_ok(
  $$insert into private.otp_channel_prefs (phone_hash, channel, expires_at)
    values (convert_to('+919800000000', 'utf8'), 'sms', now())$$,
  '23514', null, 'a phone is stored as its 32-byte hash only'
);
select throws_ok(
  $$insert into private.otp_channel_prefs (phone_hash, channel, expires_at)
    values (decode(repeat('ab', 32), 'hex'), 'telegram', now())$$,
  '23514', null, 'only WhatsApp or SMS'
);
select lives_ok(
  $$insert into private.otp_channel_prefs (phone_hash, channel, language, expires_at)
    values (decode(repeat('ab', 32), 'hex'), 'sms', 'hi', now() + interval '3 minutes')$$,
  'a hashed phone with a channel and a language is kept'
);

select * from finish();
rollback;
