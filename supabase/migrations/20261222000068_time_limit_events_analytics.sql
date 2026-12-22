-- Three small things for production (docs/04 §11, §12, §15.63):
--
-- 1. A time limit on database statements. The API reaches Postgres through the transaction-mode
--    pooler, where a limit set by the client does not stay with its connection, so the limit
--    belongs to the role the API signs in as, in this database only. 15 seconds is as long as the
--    apps wait for an answer. The worker sets its own, longer one (apps/worker/src/db.ts), and
--    Supabase's own roles keep theirs. A later migration with a slow statement (an index on a
--    big table) starts with `set statement_timeout = 0;`.
do $$
begin
  execute format('alter role %I in database %I set statement_timeout = %L',
                 current_user, current_database(), '15s');
end $$;

-- 2. How long payment providers' raw webhook events are kept. Pending the founder's accountant:
--    null keeps them all. What was bought, paid and refunded stays in public.purchases either way.
insert into ref.app_config (key, value, is_public, description) values
  ('payments.event_retention_days', 'null'::jsonb, false,
   'Days a handled payment webhook event is kept. Pending the accountant: null = keep all');
create index payment_events_processed_idx on private.payment_events (received_at)
  where processed_at is not null;

-- 3. Up to when usage events were sent to PostHog (PRD §11), one row. The worker reads events from
--    the tables below it in time order, only for members who allowed analytics.
create table private.analytics_cursor (
  id         boolean primary key default true,
  sent_until timestamptz not null default now(),
  constraint analytics_cursor_one_chk check (id)
);
alter table private.analytics_cursor enable row level security;
revoke all on private.analytics_cursor from public, anon, authenticated;
comment on table private.analytics_cursor is 'PRD §11: usage events before this time were sent (or there was no consent for them)';

-- When a purchase was paid: valid_from can be later (a pass bought on top of a running one).
alter table public.purchases add column paid_at timestamptz;
comment on column public.purchases.paid_at is 'When the payment was confirmed; null before, and for purchases paid before this column existed';
create function private.purchase_paid_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status is distinct from 'paid') then
    new.paid_at := coalesce(new.paid_at, now());
  end if;
  return new;
end $$;
revoke execute on function private.purchase_paid_at() from public, anon, authenticated;
create trigger purchases_paid_at before insert or update of status on public.purchases
  for each row execute function private.purchase_paid_at();
