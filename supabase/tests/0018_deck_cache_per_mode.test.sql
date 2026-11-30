-- pgTAP: one cached deck per member and mode (migration 0018).
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000018a1', 'authenticated', 'authenticated', '919600001801');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000018a1', 'Asha', 'need_room');

select lives_ok($$insert into public.deck_cache (user_id, mode, items, params_hash) values
  ('00000000-0000-4000-8000-0000000018a1', 'rooms', '[]', 'h'),
  ('00000000-0000-4000-8000-0000000018a1', 'people', '[]', 'h')$$,
  'a member keeps a rooms deck and a people deck');
select throws_ok($$insert into public.deck_cache (user_id, mode, items, params_hash) values
  ('00000000-0000-4000-8000-0000000018a1', 'rooms', '[]', 'h2')$$,
  '23505', null, 'one deck per mode');

select * from finish();
rollback;
