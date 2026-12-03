-- 0028 — Reports, and the purge of ended chats (T5.8; FR-CHAT-06, 07, FR-ADM-05; docs/05 §8.13;
-- docs/04 §6.10, §12, §15.22).
--
-- public.reports: a member reports another member, a listing or a message. Safety reasons
--   (harassment, threats) are priority 1 for the moderation queue (FR-ADM-05). A report made from
--   a chat keeps its match (`match_id`), so the chat's messages stay for moderators while the
--   report is open, even past the purge below. Written and read by the API only.
-- public.matches.chat_purged_at: when a closed chat's history was deleted (FR-CHAT-07: 90 days
--   after an unmatch, 12 months after any other close; docs/04 §12). The match row itself stays.

create table public.reports (
  id              uuid primary key default gen_random_uuid(),
  reporter_id     uuid not null references public.profiles(id) on delete cascade,
  target_type     public.report_target not null,
  target_id       uuid not null,
  -- Whose the target is: the member, the listing's owner, the message's sender.
  target_user_id  uuid references public.profiles(id) on delete set null,
  -- The chat it was reported from, kept for moderators (holds the chat's purge while open).
  match_id        uuid references public.matches(id) on delete set null,
  reason          public.report_reason not null,
  details         text,
  priority        smallint not null default 3,
  status          public.report_status not null default 'open',
  action          public.mod_action,
  resolver_id     uuid,
  resolution_note text,
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  constraint reports_details_chk check (details is null or char_length(details) between 1 and 1000),
  constraint reports_priority_chk check (priority between 1 and 3),
  constraint reports_not_self_chk check (target_user_id is null or target_user_id <> reporter_id),
  constraint reports_resolved_chk check (
    (status in ('actioned', 'dismissed')) = (resolved_at is not null)),
  constraint reports_note_chk check (resolution_note is null or char_length(resolution_note) <= 2000)
);
create index reports_queue_idx on public.reports (status, priority, created_at)
  where status in ('open', 'in_review');
create index reports_reporter_idx on public.reports (reporter_id, created_at desc);
create index reports_target_user_idx on public.reports (target_user_id) where target_user_id is not null;
create index reports_match_idx on public.reports (match_id) where match_id is not null;

-- One open report per reporter and target: reporting again adds nothing to the queue.
create unique index reports_open_once_idx on public.reports (reporter_id, target_type, target_id)
  where status in ('open', 'in_review');

alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;

comment on table public.reports is
  'Member reports (T5.8). Priority 1 = safety (FR-ADM-05). API only; moderators work them in the admin app (M6).';

alter table public.matches add column chat_purged_at timestamptz,
  add constraint matches_purged_chk check (chat_purged_at is null or status = 'closed');
-- The daily purge: closed chats not yet purged, by when they closed.
create index matches_purge_due_idx on public.matches (closed_at)
  where status = 'closed' and chat_purged_at is null;
