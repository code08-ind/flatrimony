-- 0061 — Live video tours in chat (FR-SAFE-06, P1 v1.1; docs/05 §8.10).
--
-- In an open chat where one of the two is relocating (category `relocating`), either member can
-- start a live video tour: a room at the video provider that both join from the chat. One live
-- tour per match; it ends when a member ends it or when it expires (30 minutes). Nothing of the
-- call (video, audio, who said what) is stored here: only that a tour happened and when, for
-- safety reviews. The vendor is Blocked on the founder (100ms, Agora, Daily, LiveKit…).
--
-- Expand-only: a new table.

create table public.video_tours (
  id          uuid primary key default gen_random_uuid(),
  match_id    uuid not null references public.matches(id) on delete cascade,
  started_by  uuid references public.profiles(id) on delete set null,
  provider    text not null,
  -- The provider's room id (opaque; never a phone number or a name).
  room_ref    text not null,
  started_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  ended_at    timestamptz,
  ended_by    uuid references public.profiles(id) on delete set null,
  constraint video_tours_expiry_chk check (expires_at > started_at
                                           and expires_at <= started_at + interval '30 minutes'),
  constraint video_tours_end_chk check (ended_at is null or ended_at >= started_at),
  constraint video_tours_room_chk check (char_length(room_ref) between 1 and 200
                                         and room_ref !~ '\d{10}')
);
create index video_tours_match_idx on public.video_tours (match_id, started_at desc);
-- One tour not yet ended per match (an expired one is ended before a new one starts).
create unique index video_tours_one_open_idx on public.video_tours (match_id) where ended_at is null;

alter table public.video_tours enable row level security;
revoke all on public.video_tours from anon, authenticated;

comment on table public.video_tours is
  'Live video tours in chat (FR-SAFE-06): that a tour happened and when. Never any of the call.';
