-- 0030 — Broker risk score and the automatic pause (T6.4; PRD §9.3; FR-ADM-02, 03; docs/04 §6.9,
-- §15.24).
--
-- PRD §9.3: "A risk score above a threshold auto-pauses the account pending review." The worker
-- (`broker.risk`, daily as docs/04 §11 says) adds up a member's broker signals into a score and, above the
-- threshold, pauses the account: never a ban or a suspension, and always a `system` moderation
-- action that waits for a human (0029). This migration holds the parts the database keeps:
--
--   public.mod_action 'pause'   the automatic (or a moderator's) pause pending review.
--   profiles.review_hold_at     set while a pause holds the account: the member is out of discovery
--                               (`is_paused`) and cannot unpause themselves; an account restore
--                               (a `restore` that names no content) lifts it, leaving the member
--                               paused if they had paused themselves before (`hold_was_paused`).
--   private.broker_risk         each member's current score, for the admin app's signals queue.
--   ref.app_config              `broker_risk.pause_threshold`: no number is in the docs, so it is
--                               null (scores are kept, nobody is paused) until the founder sets one
--                               (docs/07 T6.4).
--
-- Duplicate photos across owners (a listing check, T3.8) become `dup_photo` signals once each.

alter type public.mod_action add value if not exists 'pause';

alter table public.profiles add column review_hold_at timestamptz,
  add column hold_was_paused boolean not null default false,
  add constraint profiles_review_hold_chk check (review_hold_at is null or is_paused);
comment on column public.profiles.review_hold_at is
  'Paused pending moderator review (T6.4): hidden like is_paused, and only a restore lifts it.';

create table private.broker_risk (
  user_id        uuid primary key references public.profiles(id) on delete cascade,
  -- Sum of the weights of the member's signals since staff last decided on them (`counted_from`).
  score          integer not null,
  signals        integer not null,
  counted_from   timestamptz,
  last_signal_at timestamptz,
  computed_at    timestamptz not null default now(),
  constraint broker_risk_score_chk check (score >= 0 and signals >= 0)
);
-- The decisions that restart a score (account restores, reviews), found by time.
create index moderation_actions_created_idx on private.moderation_actions (created_at);
create index moderation_actions_reviewed_idx on private.moderation_actions (reviewed_at) where reviewed_at is not null;
create index broker_risk_score_idx on private.broker_risk (score desc) where score > 0;

alter table private.broker_risk enable row level security;
revoke all on private.broker_risk from public, anon, authenticated;

comment on table private.broker_risk is
  'Broker risk score per member (T6.4, PRD §9.3), recomputed by the worker. API and worker only.';

-- One `dup_photo` signal per listing finding.
create unique index broker_signals_listing_flag_idx on private.broker_signals ((details ->> 'listingFlagId'))
  where signal = 'dup_photo';

-- A pause holds the account until an account restore (one naming no content: restoring a removed
-- photo or listing is not a verdict on the account): applied here so no path can record one without
-- the other. The member's own pause is remembered and kept. (Comparing as text: the enum value is
-- new in this migration.)
create or replace function private.apply_review_hold() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.target_user is null then
    return null;
  end if;
  if new.action::text = 'pause' then
    update public.profiles
       set hold_was_paused = case when review_hold_at is null then is_paused else hold_was_paused end,
           is_paused = true, review_hold_at = coalesce(review_hold_at, new.created_at)
     where id = new.target_user;
  elsif new.action::text = 'restore' and new.content_id is null then
    update public.profiles set is_paused = hold_was_paused, review_hold_at = null, hold_was_paused = false
     where id = new.target_user and review_hold_at is not null;
  end if;
  return null;
end $$;
revoke execute on function private.apply_review_hold() from public, anon, authenticated;

create trigger moderation_actions_review_hold
  after insert on private.moderation_actions
  for each row execute function private.apply_review_hold();

insert into ref.app_config (key, value, is_public, description) values
  ('broker_risk.pause_threshold', 'null'::jsonb, false,
   'Broker risk score at which an account is paused for review (PRD §9.3). Pending founder decision: null = never pause');
