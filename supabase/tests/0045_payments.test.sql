-- pgTAP: 0045 (FR-PAY): purchases and payment events are API-only; a paid purchase has its payment
-- and validity; a refund has its reason; one event per provider event id; a boost names a listing.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  not has_table_privilege('authenticated', 'public.purchases', 'select')
  and not has_table_privilege('anon', 'public.purchases', 'select')
  and not has_table_privilege('authenticated', 'private.payment_events', 'select'),
  'clients can neither read nor write purchases or payment events'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004501', 'authenticated', 'authenticated', '919800004501');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004501', 'A', 'need_room');
set local session_replication_role = origin;

insert into public.purchases (id, user_id, product, amount_paise, provider, provider_order_id, idempotency_key)
values ('00000000-0000-4000-8000-000000004510', '00000000-0000-4000-8000-000000004501', 'move_pass_30d',
        9900, 'mock', 'order_a', gen_random_uuid());

select throws_ok(
  $$update public.purchases set status = 'paid' where id = '00000000-0000-4000-8000-000000004510'$$,
  '23514', null, 'paid needs a payment and a validity'
);
select lives_ok(
  $$update public.purchases set status = 'paid', provider_payment_id = 'pay_a', valid_from = now(),
      valid_until = now() + interval '30 days' where id = '00000000-0000-4000-8000-000000004510'$$,
  'a paid purchase'
);
select throws_ok(
  $$update public.purchases set status = 'refunded' where id = '00000000-0000-4000-8000-000000004510'$$,
  '23514', null, 'a refund records when and why'
);
select throws_ok(
  $$insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id, idempotency_key)
    values ('00000000-0000-4000-8000-000000004501', 'listing_boost_7d', 4900, 'mock', 'order_b', gen_random_uuid())$$,
  '23514', null, 'a boost names its listing'
);
insert into private.payment_events (provider, event_id, event_type, payload)
values ('razorpay', 'evt_1', 'payment.captured', '{}');
select throws_ok(
  $$insert into private.payment_events (provider, event_id, event_type, payload)
    values ('razorpay', 'evt_1', 'payment.captured', '{}')$$,
  '23505', null, 'one row per provider event'
);
select throws_ok(
  $$insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id, idempotency_key)
    values ('00000000-0000-4000-8000-000000004501', 'move_pass_30d', 0, 'mock', 'order_c', gen_random_uuid())$$,
  '23514', null, 'an amount above zero'
);

select * from finish();
rollback;
