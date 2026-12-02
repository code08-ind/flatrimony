-- 0026 — Alerts to trusted contacts (T5.6; FR-SAFE-01..03; docs/05 §8.12, docs/04 §15.20).
--
-- Starting safety sharing or an SOS texts each trusted contact the session's link. The API sends
-- at once; one that fails is retried by the worker's tick, and the app names any contact it could
-- not reach ("We couldn't reach Priya — call 112 if you need help"). One row per contact and
-- session: who it was for (named as they were then, so a removed contact is still named), how it
-- went, and, while the session is live, the link's token encrypted so a retry can send it again.
-- The token is wiped when the session ends; the share page itself looks sessions up by hash.

create table private.safety_alerts (
  id              uuid primary key default gen_random_uuid(),
  session_id      uuid not null references public.safety_sessions(id) on delete cascade,
  contact_id      uuid references public.trusted_contacts(id) on delete set null,
  contact_name    text not null,
  locale          text not null,
  -- AES-256-GCM in the API (docs/04 §13), context the session id: version (1) ‖ iv (12) ‖ ciphertext ‖ tag (16).
  token_enc       bytea,
  status          text not null default 'pending',
  attempts        smallint not null default 0,
  last_attempt_at timestamptz,
  sent_at         timestamptz,
  created_at      timestamptz not null default now(),
  constraint safety_alerts_contact_key unique (session_id, contact_id),
  constraint safety_alerts_name_chk check (
    char_length(contact_name) between 1 and 60 and public.is_display_text(contact_name)),
  constraint safety_alerts_locale_chk check (locale in ('en', 'hi')),
  constraint safety_alerts_status_chk check (status in ('pending', 'sent', 'failed')),
  constraint safety_alerts_sent_chk check ((status = 'sent') = (sent_at is not null)),
  constraint safety_alerts_attempts_chk check (attempts between 0 and 20),
  constraint safety_alerts_token_chk check (
    token_enc is null or (octet_length(token_enc) >= 1 + 12 + 1 + 16 and get_byte(token_enc, 0) = 1))
);
-- Retries: pending alerts by their last attempt.
create index safety_alerts_pending_idx on private.safety_alerts (last_attempt_at)
  where status = 'pending';
create index safety_alerts_contact_idx on private.safety_alerts (contact_id) where contact_id is not null;

-- An alert goes to one of the session's member's own contacts, and moves forward only: pending to
-- sent or failed, never back; a sent or failed alert keeps its outcome.
create or replace function private.check_safety_alert() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.session_id is distinct from old.session_id
                           or new.contact_name is distinct from old.contact_name
                           or new.created_at is distinct from old.created_at
                           or (new.contact_id is distinct from old.contact_id and new.contact_id is not null)) then
    raise exception 'safety_alert_immutable' using errcode = '23514',
      detail = 'An alert keeps its session, contact and name';
  end if;
  if tg_op = 'UPDATE' and old.status <> 'pending' and new.status is distinct from old.status then
    raise exception 'safety_alert_status' using errcode = '23514',
      detail = 'A sent or failed alert keeps its outcome';
  end if;
  if tg_op = 'INSERT' and new.contact_id is not null and not exists (
    select 1 from public.trusted_contacts t join public.safety_sessions s on s.user_id = t.user_id
     where t.id = new.contact_id and s.id = new.session_id) then
    raise exception 'not_own_contact' using errcode = '23514',
      detail = 'An alert goes to one of the session member''s own trusted contacts';
  end if;
  return new;
end $$;
revoke execute on function private.check_safety_alert() from public, anon, authenticated;

create trigger safety_alerts_check
  before insert or update on private.safety_alerts
  for each row execute function private.check_safety_alert();

-- RLS on with no policies (docs/04 §7: every table); the private schema is never exposed.
alter table private.safety_alerts enable row level security;
revoke all on private.safety_alerts from public, anon, authenticated;

comment on table private.safety_alerts is
  'Texts to trusted contacts for a safety session or SOS (T5.6). The token is kept encrypted only while the session is live.';

-- Points: 0021's trigger read the session without a lock, so a point inserted while "I'm safe" was
-- committing could slip past its deletion and stay until the next purge. The session row is now
-- read FOR SHARE: the insert waits for the end to commit, sees it, and is refused.
create or replace function private.check_safety_point() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'safety_point_immutable' using errcode = '23514',
      detail = 'A recorded location point is never changed';
  end if;
  perform 1 from public.safety_sessions s where s.id = new.session_id for share;
  if not exists (
    select 1 from public.safety_sessions s
     where s.id = new.session_id and s.ended_at is null and s.expires_at > now()
       and new.recorded_at between s.started_at - interval '5 minutes' and now() + interval '1 minute') then
    raise exception 'safety_session_over' using errcode = '23514',
      detail = 'Location points are only recorded during a live session';
  end if;
  return new;
end $$;
revoke execute on function private.check_safety_point() from public, anon, authenticated;
