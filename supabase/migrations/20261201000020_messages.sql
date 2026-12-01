-- 0020 — Messages (T5.1; docs/04 §6.6, §7, §8.5; FR-CHAT-01, 02, 05, 07).
--
-- One chat per match. The API writes every message (it checks that both members are DigiLocker-
-- verified, the new-conversation cap and the scam/broker keywords, FR-CHAT-01, 04, 05); clients
-- only read, through RLS and Realtime. Differences from the §6.6 sketch:
--   * a system message (kind 'system') has no sender and every other kind has one (checked when
--     written; sender_id becomes null later only when that account is deleted);
--   * the sender is one of the match's two members, and members write only in an open match;
--   * a deleted message stays as a tombstone (body and metadata wiped by trigger), so the other
--     member's app sees the deletion live instead of the message silently staying on screen; what
--     it said is kept in private.message_tombstones for moderation (a report can still see it),
--     never readable by a client, and purged with the chat;
--   * members read a match's messages only while it is open: unmatching or blocking ends the chat
--     for both (FR-CHAT-06, 07); closed chats are kept for moderation and purged by a job (docs/04
--     §12: 90 days after an unmatch, 12 months after any other close);
--   * receipts are set once and never move: delivered_at and read_at are not before created_at,
--     and a read message was delivered.

create table public.messages (
  id           uuid primary key default gen_random_uuid(),
  match_id     uuid not null references public.matches(id) on delete cascade,
  -- Null for system messages, and once the sender's account is deleted.
  sender_id    uuid references public.profiles(id) on delete set null,
  kind         public.message_kind not null default 'text',
  body         text,
  -- Image key, meet-up id, contact share... (an object; the API defines the keys per kind).
  metadata     jsonb not null default '{}',
  -- The client's idempotency key: a retried send is one message.
  client_id    uuid not null,
  -- A scam or broker keyword hit (FR-CHAT-05): the recipient sees a warning.
  is_flagged   boolean not null default false,
  created_at   timestamptz not null default now(),
  delivered_at timestamptz,
  read_at      timestamptz,
  deleted_at   timestamptz,
  unique (match_id, client_id),
  constraint messages_body_len_chk check (body is null or char_length(body) between 1 and 2000),
  -- A live text message has something visible in its body (not only spaces, line breaks or
  -- invisible characters such as zero-width spaces); a tombstone has none.
  constraint messages_body_chk check (
    deleted_at is not null or kind <> 'text' or (body is not null and body ~ '[^[:space:][:cntrl:]\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]')),
  constraint messages_tombstone_chk check (deleted_at is null or (body is null and metadata = '{}')),
  constraint messages_metadata_chk check (jsonb_typeof(metadata) = 'object'),
  constraint messages_delivered_chk check (delivered_at is null or delivered_at >= created_at),
  constraint messages_read_chk check (
    read_at is null or (delivered_at is not null and read_at >= delivered_at)),
  constraint messages_deleted_chk check (deleted_at is null or deleted_at >= created_at)
);
create index messages_match_created_idx on public.messages (match_id, created_at desc);
-- Account purges and the new-conversation cap (FR-CHAT-04) look messages up by sender.
create index messages_sender_idx on public.messages (sender_id, created_at desc)
  where sender_id is not null;
-- Unread counts per match.
create index messages_unread_idx on public.messages (match_id) where read_at is null and deleted_at is null;

-- What deleted messages said, for moderation only: RLS on, no grants (the API's reviewers read
-- it). Its rows go with the match (cascade) and with the chat purge.
create table private.message_tombstones (
  message_id  uuid primary key,
  match_id    uuid not null references public.matches(id) on delete cascade,
  sender_id   uuid references public.profiles(id) on delete set null,
  body        text,
  metadata    jsonb not null,
  created_at  timestamptz not null,
  deleted_at  timestamptz not null
);
create index message_tombstones_match_idx on private.message_tombstones (match_id);
create index message_tombstones_sender_idx on private.message_tombstones (sender_id)
  where sender_id is not null;
alter table private.message_tombstones enable row level security;
revoke all on private.message_tombstones from public, anon, authenticated;

-- The chat purge (docs/04 §12) finds closed matches by when they closed.
create index matches_closed_at_idx on public.matches (closed_at) where status = 'closed';

-- ---------------------------------------------------------------------------
-- Consistency triggers
-- ---------------------------------------------------------------------------

-- Written messages: a system message has no sender, any other has one of the match's members.
-- A message keeps its match, sender, kind and idempotency key.
create or replace function private.check_message() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if (new.kind = 'system') <> (new.sender_id is null) then
      raise exception 'message_sender' using errcode = '23514',
        detail = 'A system message has no sender; every other message has one';
    end if;
    if new.sender_id is not null and not exists (
      select 1 from public.matches m
       where m.id = new.match_id and new.sender_id in (m.user_a, m.user_b)) then
      raise exception 'not_match_member' using errcode = '23514',
        detail = 'Only the two members of a match can write in its chat';
    end if;
    if new.sender_id is not null and exists (
      select 1 from public.matches m where m.id = new.match_id and m.status = 'closed') then
      raise exception 'match_closed' using errcode = '23514',
        detail = 'A closed match''s chat takes no new messages';
    end if;
  else
    if new.match_id is distinct from old.match_id or new.kind is distinct from old.kind
       or new.client_id is distinct from old.client_id or new.created_at is distinct from old.created_at
       -- The sender only ever goes away, and only with their account (the foreign key's set null).
       or (new.sender_id is distinct from old.sender_id and (new.sender_id is not null
           or exists (select 1 from public.profiles p where p.id = old.sender_id))) then
      raise exception 'message_immutable' using errcode = '23514',
        detail = 'A message keeps its match, sender, kind, client id and time';
    end if;
    if old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at then
      raise exception 'message_immutable' using errcode = '23514',
        detail = 'A deleted message stays deleted, as of when it was deleted';
    end if;
    -- Receipts are set once and never move (delivered, then read).
    if (old.delivered_at is not null and new.delivered_at is distinct from old.delivered_at)
       or (old.read_at is not null and new.read_at is distinct from old.read_at) then
      raise exception 'message_receipt' using errcode = '23514',
        detail = 'A receipt is set once and never moves';
    end if;
    -- Deleting wipes the content: only a tombstone remains for the members. What it said is kept
    -- privately for moderation (a report after the deletion can still see it).
    if new.deleted_at is not null and old.deleted_at is null then
      insert into private.message_tombstones (message_id, match_id, sender_id, body, metadata, created_at, deleted_at)
      values (old.id, old.match_id, old.sender_id, old.body, old.metadata, old.created_at, new.deleted_at)
      on conflict (message_id) do nothing;
    end if;
    if new.deleted_at is not null then
      new.body := null;
      new.metadata := '{}';
    end if;
  end if;
  return new;
end $$;
revoke execute on function private.check_message() from public, anon, authenticated;

create trigger messages_check
  before insert or update on public.messages
  for each row execute function private.check_message();

-- docs/04 §8.5: the match's last message time, and "chatting" after the first text message.
create or replace function private.messages_after_insert() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.matches
     set last_message_at = greatest(coalesce(last_message_at, new.created_at), new.created_at),
         status = case when status = 'matched' and new.kind = 'text' then 'chatting' else status end
   where id = new.match_id
     -- A closed match's place in the chat list stays where it was.
     and status <> 'closed';
  return null;
end $$;
revoke execute on function private.messages_after_insert() from public, anon, authenticated;

create trigger messages_after_insert
  after insert on public.messages
  for each row execute function private.messages_after_insert();

-- ---------------------------------------------------------------------------
-- Access (docs/04 §7): the two members read an open match's messages; tombstones included. All
-- writes go through the API.
-- ---------------------------------------------------------------------------
alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;

create policy messages_select_member on public.messages for select to authenticated
  using (exists (
    select 1 from public.matches m
     where m.id = messages.match_id
       and public.uid() in (m.user_a, m.user_b)
       and m.status <> 'closed'));

-- Realtime: new messages, receipts and deletions reach both apps live (RLS applies to inserts and
-- updates). A row deleted outright (a purge) sends only its id, which tells nobody anything.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
