-- FR-CHAT-09 (P1): a short "house rules" quiz both members of a match answer in chat (overnight
-- guests, cleaning, bills, quiet hours, groceries). One row per member per match; the answers are
-- checked by the API (packages/shared HOUSE_RULES) and must be a JSON object here. A member sees
-- the other's answers only after answering (the API decides). API-only: RLS on, no client grants.
create table private.house_rules_answers (
  match_id   uuid not null references public.matches (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  answers    jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (match_id, user_id),
  constraint house_rules_answers_object_chk check (jsonb_typeof(answers) = 'object')
);

alter table private.house_rules_answers enable row level security;
revoke all on private.house_rules_answers from public, anon, authenticated;

comment on table private.house_rules_answers is
  'FR-CHAT-09: each member''s house-rules quiz answers for a match';
