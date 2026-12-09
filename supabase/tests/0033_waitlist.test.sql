-- pgTAP: 0033 (T0.4): the waitlist is API-only and keeps one row per contact, with valid values.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select ok(
  not has_table_privilege('anon', 'private.waitlist', 'select')
  and not has_table_privilege('authenticated', 'private.waitlist', 'select')
  and not has_table_privilege('anon', 'private.waitlist', 'insert')
  and not has_table_privilege('authenticated', 'private.waitlist', 'insert'),
  'clients can neither read nor write the waitlist'
);

insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, area_slug, budget, locale, notice_version)
values ('phone', decode(repeat('ab', 32), 'hex'), '\x01', 'professional', 'noida-sector-62', '18k_25k', 'en', 'waitlist-test');

select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, locale, notice_version)
    values ('phone', decode(repeat('ab', 32), 'hex'), '\x02', 'student', 'hi', 'waitlist-test')$$,
  '23505', null, 'one row per contact'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, locale, notice_version)
    values ('fax', decode(repeat('cd', 32), 'hex'), '\x02', 'student', 'en', 'waitlist-test')$$,
  '23514', null, 'a phone or an email only'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, locale, notice_version)
    values ('email', decode(repeat('cd', 16), 'hex'), '\x02', 'student', 'en', 'waitlist-test')$$,
  '23514', null, 'the hash is 32 bytes'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, locale, notice_version)
    values ('email', decode(repeat('cd', 32), 'hex'), '\x02', 'landlord', 'en', 'waitlist-test')$$,
  '23514', null, 'only the four personas (no landlords or brokers)'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, budget, locale, notice_version)
    values ('email', decode(repeat('cd', 32), 'hex'), '\x02', 'student', '1_lakh', 'en', 'waitlist-test')$$,
  '23514', null, 'only the listed budget bands'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, locale, notice_version)
    values ('email', decode(repeat('cd', 32), 'hex'), '\x02', 'student', 'fr', 'waitlist-test')$$,
  '23514', null, 'English or Hindi only'
);
select throws_ok(
  $$insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, area_slug, locale, notice_version)
    values ('email', decode(repeat('cd', 32), 'hex'), '\x02', 'student', repeat('a', 65), 'en', 'waitlist-test')$$,
  '23514', null, 'an area slug of at most 64 characters'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'private.waitlist'::regclass),
  'row-level security is on'
);

select * from finish();
rollback;
