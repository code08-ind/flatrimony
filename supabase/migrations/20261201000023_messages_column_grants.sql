-- 0023 — What members may read of a message (T5.3 review; FR-CHAT-05).
--
-- 0020 let members SELECT every column of their chats' messages (RLS picks the rows). Two columns
-- are the API's own: `is_flagged` (a scam or broker word hit: the API shows the recipient a
-- warning and never tells the sender, so a scammer cannot tune their wording against the filter)
-- and `client_id` (the sending app's idempotency key). Reads through PostgREST and Realtime now
-- see only the other columns; the API reads everything with its own role.

revoke select on public.messages from authenticated;
grant select (id, match_id, sender_id, kind, body, metadata, created_at, delivered_at, read_at, deleted_at)
  on public.messages to authenticated;
