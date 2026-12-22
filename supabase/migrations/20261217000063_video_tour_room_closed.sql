-- 0063 — Video tours: when the provider's room was closed (T16.4, FR-SAFE-06).
--
-- A tour that ends (a member ends it, it runs out of time, the chat closes or a block) must have
-- its room closed at the video provider, or its link would stay good. Closing can fail (the
-- provider is down), so the worker's sweep retries every ended or expired tour whose room is not
-- recorded as closed.
--
-- Expand-only: a new nullable column and an index.

alter table public.video_tours add column room_closed_at timestamptz;

-- The sweep's work list: open rooms of the provider, oldest first.
create index video_tours_unclosed_idx on public.video_tours (expires_at)
  where room_closed_at is null;

comment on column public.video_tours.room_closed_at is
  'When the room was closed at the provider; null while it may still be open (the worker retries).';
