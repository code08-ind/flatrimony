-- T4.5 follow-up (docs/05 §8.8 ranking): card impressions, so the new-member boost ends once a new
-- member has been shown enough. An impression is one member being shown another's card in a deck or
-- list page; it is kept once per viewer, so a count is how many different members saw the card.
--
-- Only cards of members who joined in the last 14 days are recorded (the boost's window), and rows
-- older than 14 days are purged daily: the table never outgrows two weeks of new members.
-- API-only: RLS on, no client grants. Both members' rows go with either account.
create table private.card_impressions (
  target_id uuid not null references public.profiles (id) on delete cascade,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  seen_at   timestamptz not null default now(),
  primary key (target_id, viewer_id),
  constraint card_impressions_not_self_chk check (target_id <> viewer_id)
);
create index card_impressions_seen_idx on private.card_impressions (seen_at);
create index card_impressions_viewer_idx on private.card_impressions (viewer_id);

alter table private.card_impressions enable row level security;
revoke all on private.card_impressions from public, anon, authenticated;

comment on table private.card_impressions is 'T4.5: which members were shown a new member''s card (once each), for the new-member boost';
