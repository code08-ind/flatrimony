-- pgTAP: alerts to trusted contacts (T5.6, migration 0026).
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

-- a1 has a contact (c1) and a session (s1); b2 has a contact (c2).
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000026a1', 'authenticated', 'authenticated', '919600002601'),
  ('00000000-0000-4000-8000-0000000026b2', 'authenticated', 'authenticated', '919600002602');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000026a1', 'Asha', 'need_room'),
  ('00000000-0000-4000-8000-0000000026b2', 'Meera', 'need_room');
insert into public.trusted_contacts (id, user_id, name, phone_enc, phone_last4) values
  ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026a1', 'Priya',
   '\x01' || extensions.gen_random_bytes(40), '3210'),
  ('00000000-0000-4000-8000-0000000026c2', '00000000-0000-4000-8000-0000000026b2', 'Ravi',
   '\x01' || extensions.gen_random_bytes(40), '4321');
insert into public.safety_sessions (id, user_id, type, share_token_hash, expires_at) values
  ('00000000-0000-4000-8000-0000000026d1', '00000000-0000-4000-8000-0000000026a1', 'visit',
   extensions.gen_random_bytes(32), now() + interval '1 hour');

select lives_ok($$insert into private.safety_alerts (id, session_id, contact_id, contact_name, locale, token_enc)
  values ('00000000-0000-4000-8000-0000000026e1', '00000000-0000-4000-8000-0000000026d1',
          '00000000-0000-4000-8000-0000000026c1', 'Priya', 'en', '\x01' || extensions.gen_random_bytes(60))$$,
  '1. an alert to the member''s own contact');
select throws_ok($$insert into private.safety_alerts (session_id, contact_id, contact_name, locale)
  values ('00000000-0000-4000-8000-0000000026d1', '00000000-0000-4000-8000-0000000026c2', 'Ravi', 'en')$$,
  '23514', 'not_own_contact', '2. never to another member''s contact');
select throws_ok($$insert into private.safety_alerts (session_id, contact_id, contact_name, locale)
  values ('00000000-0000-4000-8000-0000000026d1', '00000000-0000-4000-8000-0000000026c1', 'Priya', 'en')$$,
  '23505', null, '3. one alert per contact and session');
select throws_ok($$insert into private.safety_alerts (session_id, contact_name, locale)
  values ('00000000-0000-4000-8000-0000000026d1', 'Dev', 'fr')$$,
  '23514', null, '4. English or Hindi texts only');
select throws_ok($$update private.safety_alerts set status = 'sent'
  where id = '00000000-0000-4000-8000-0000000026e1'$$,
  '23514', null, '5. a sent alert records when');
select lives_ok($$update private.safety_alerts set status = 'sent', sent_at = now(), attempts = 1
  where id = '00000000-0000-4000-8000-0000000026e1'$$, '6. pending to sent');
select throws_ok($$update private.safety_alerts set status = 'pending', sent_at = null
  where id = '00000000-0000-4000-8000-0000000026e1'$$,
  '23514', 'safety_alert_status', '7. a sent alert keeps its outcome');
select throws_ok($$update private.safety_alerts set contact_name = 'Someone else'
  where id = '00000000-0000-4000-8000-0000000026e1'$$,
  '23514', 'safety_alert_immutable', '8. an alert keeps its contact''s name');
select lives_ok($$delete from public.trusted_contacts where id = '00000000-0000-4000-8000-0000000026c1'$$,
  '9. removing the contact keeps the alert (named as they were)');
select is((select contact_name from private.safety_alerts where id = '00000000-0000-4000-8000-0000000026e1'),
  'Priya', '10. still named Priya, with no contact');

select * from finish();
rollback;
