-- pgTAP: 0035 (T7.1): Play review accounts are API-only, and they and real members never meet.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, aud, role) values
  ('00000000-0000-4000-8000-0000000035a1', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000035a2', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000035b1', 'authenticated', 'authenticated');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000035a1', 'Reviewer A', 'need_room'),
  ('00000000-0000-4000-8000-0000000035a2', 'Reviewer B', 'need_room'),
  ('00000000-0000-4000-8000-0000000035b1', 'Member', 'need_room');
insert into private.review_accounts (user_id, created_by) values
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035b1'),
  ('00000000-0000-4000-8000-0000000035a2', '00000000-0000-4000-8000-0000000035b1');

select ok(
  not has_table_privilege('anon', 'private.review_accounts', 'select')
  and not has_table_privilege('authenticated', 'private.review_accounts', 'select'),
  'clients cannot read the review accounts'
);
select ok(
  private.same_review_world('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035a2'),
  'two review accounts are in the same world'
);
select ok(
  not private.same_review_world('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035b1'),
  'a review account and a real member are not'
);
select throws_ok(
  $$insert into public.swipes (swiper_id, target_id, action)
    values ('00000000-0000-4000-8000-0000000035b1', '00000000-0000-4000-8000-0000000035a1', 'like')$$,
  '23514', 'review_world', 'a real member cannot like a review account'
);
select throws_ok(
  $$insert into public.matches (user_a, user_b, kind, score, breakdown)
    values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035b1', 'person', 50, '{}')$$,
  '23514', 'review_world', 'no match across the wall'
);
select lives_ok(
  $$insert into public.matches (user_a, user_b, kind, score, breakdown)
    values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035a2', 'person', 50, '{}')$$,
  'two review accounts can match'
);

select * from finish();
rollback;
