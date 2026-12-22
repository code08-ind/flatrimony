-- T16.1: where a sign-in code should go (WhatsApp or SMS). The app says it to one API instance just
-- before Supabase Auth's Send SMS hook asks another, so it cannot live in an instance's memory.
--
-- The phone is only its HMAC (HASH_PEPPER), as in private.user_contact. A row counts for 3 minutes
-- and the worker deletes it after (api.purge-stores). API-only: RLS on, no client grants.
create table private.otp_channel_prefs (
  phone_hash bytea primary key,
  channel    text not null,
  language   text,
  expires_at timestamptz not null,
  constraint otp_channel_prefs_hash_chk check (octet_length(phone_hash) = 32),
  constraint otp_channel_prefs_channel_chk check (channel in ('whatsapp', 'sms')),
  constraint otp_channel_prefs_language_chk check (language in ('en', 'hi'))
);
create index otp_channel_prefs_expires_idx on private.otp_channel_prefs (expires_at);

alter table private.otp_channel_prefs enable row level security;
revoke all on private.otp_channel_prefs from public, anon, authenticated;

comment on table private.otp_channel_prefs is 'T16.1: WhatsApp or SMS for the next sign-in code, per hashed phone, for 3 minutes';
