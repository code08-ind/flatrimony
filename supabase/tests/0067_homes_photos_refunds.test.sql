-- pgTAP: 0067: leaving a stay, planned move-outs, removal votes and refunds, each in one function
-- only the server may call.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone)
select ('00000000-0000-4000-8000-00000000670' || n)::uuid, 'authenticated', 'authenticated', '91980000670' || n
  from generate_series(1, 3) n;
insert into public.profiles (id, display_name, intent)
select ('00000000-0000-4000-8000-00000000670' || n)::uuid, 'M' || n, 'need_room' from generate_series(1, 3) n;
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000006710', 'active', '2026-11-01', now());
insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
select '00000000-0000-4000-8000-000000006710', ('00000000-0000-4000-8000-00000000670' || n)::uuid, '2026-11-01', now()
  from generate_series(1, 3) n;

select throws_ok(
  $$update public.stay_members set leaving_on = '2026-10-31' where user_id = '00000000-0000-4000-8000-000000006701'$$,
  '23514', null, 'nobody plans to leave before they joined');
select throws_ok(
  $$insert into public.stay_removal_votes (stay_id, target_id, voter_id) values
    ('00000000-0000-4000-8000-000000006710', '00000000-0000-4000-8000-000000006701', '00000000-0000-4000-8000-000000006701')$$,
  '23514', null, 'nobody votes to remove themselves');

update public.stay_members set leaving_on = '2026-12-10' where user_id = '00000000-0000-4000-8000-000000006701';
select is(private.apply_due_leaves('2026-12-10', 14, 100), 0, 'the planned day is still theirs');
select is(private.apply_due_leaves('2026-12-11', 14, 100), 1, 'they are moved out once it is over');
select is(private.apply_due_leaves('2026-12-11', 14, 100), 0, 'once only');
select results_eq(
  $$select left_on, leaving_on from public.stay_members where user_id = '00000000-0000-4000-8000-000000006701'$$,
  $$values ('2026-12-10'::date, null::date)$$, 'left on the planned day');
select is((select status::text from public.stays where id = '00000000-0000-4000-8000-000000006710'), 'active',
  'two remain, so the stay goes on');
select is((select count(*)::int from public.review_round_members m join public.review_rounds r on r.id = m.round_id where r.stay_id = '00000000-0000-4000-8000-000000006710'), 3, 'everyone who lived together reviews');

select private.leave_stay('00000000-0000-4000-8000-000000006710', '00000000-0000-4000-8000-000000006702', '2026-12-12', null);
select results_eq(
  $$select status::text, ended_on from public.stays where id = '00000000-0000-4000-8000-000000006710'$$,
  $$values ('ended', '2026-12-12'::date)$$, 'one left: the stay ends');
select is((select count(*)::int from public.stay_members where stay_id = '00000000-0000-4000-8000-000000006710' and left_on is null),
  0, 'and the last member leaves with it');
select is((select count(*)::int from public.review_rounds where stay_id = '00000000-0000-4000-8000-000000006710'), 1, 'no round without reveal days');

-- Two passes bought back to back: refunding the first moves the second up.
insert into public.purchases (id, user_id, product, amount_paise, provider, provider_order_id, provider_payment_id,
  idempotency_key, status, valid_from, valid_until)
values
  ('00000000-0000-4000-8000-000000006721', '00000000-0000-4000-8000-000000006703', 'move_pass_30d', 100, 'mock', 'o1', 'p1',
   gen_random_uuid(), 'paid', now(), now() + interval '30 days'),
  ('00000000-0000-4000-8000-000000006722', '00000000-0000-4000-8000-000000006703', 'move_pass_30d', 100, 'mock', 'o2', 'p2',
   gen_random_uuid(), 'paid', now() + interval '30 days', now() + interval '60 days');
select ok(private.refund_purchase('00000000-0000-4000-8000-000000006721', 'test', null), 'a paid purchase is refunded');
select ok(not private.refund_purchase('00000000-0000-4000-8000-000000006721', 'test', null), 'once');
select results_eq(
  $$select status::text, valid_from = now(), valid_until = now() + interval '30 days' from public.purchases
     where id = '00000000-0000-4000-8000-000000006722'$$,
  $$values ('paid', true, true)$$, 'the pass bought after it starts now');

select ok(not has_function_privilege('authenticated', 'private.leave_stay(uuid, uuid, date, integer)', 'execute'), 'members cannot call leave_stay');
select ok(not has_function_privilege('authenticated', 'private.apply_due_leaves(date, integer, integer)', 'execute'), 'nor apply_due_leaves');
select ok(not has_function_privilege('authenticated', 'private.refund_purchase(uuid, text, uuid)', 'execute'), 'nor refund_purchase');
select ok((select bool_and(relrowsecurity) from pg_class
  where oid in ('public.replacement_answers'::regclass, 'public.stay_removal_votes'::regclass)), 'row security is on');

select * from finish();
rollback;
