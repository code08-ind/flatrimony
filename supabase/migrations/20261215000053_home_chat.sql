-- FR-CHAT-10 (P2): a group chat for everyone living in a stay (the "home chat" on the Ghar tab).
--
-- Members living there (left_on is null) of an active stay read and write; each sees the messages
-- sent since they joined, so a new flatmate does not read the old conversation. A member who
-- leaves loses the chat. Text only. The sender's account deleted: the message stays without them
-- (set null), as in 1:1 chats, until the purge 12 months after the stay ends (docs/04 §12).
-- API-only: RLS on, no client grants.
create table public.stay_messages (
  id         uuid primary key default gen_random_uuid(),
  stay_id    uuid not null references public.stays (id) on delete cascade,
  sender_id  uuid references public.profiles (id) on delete set null,
  body       text not null,
  -- The app's id for the message: a retried send is one message.
  client_id  uuid not null,
  created_at timestamptz not null default now(),
  unique (stay_id, client_id),
  constraint stay_messages_body_chk check (
    char_length(body) between 1 and 2000
    and body ~ '[^[:space:][:cntrl:]\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]')
);
create index stay_messages_stay_idx on public.stay_messages (stay_id, created_at desc, id desc);
create index stay_messages_sender_idx on public.stay_messages (sender_id) where sender_id is not null;

alter table public.stay_messages enable row level security;
revoke all on public.stay_messages from public, anon, authenticated;

comment on table public.stay_messages is 'FR-CHAT-10: the home chat of a stay (members living there)';
