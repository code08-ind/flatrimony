-- T1.7 remainder (docs/04 §6.9, planned for 0012): the API's rate-limit counters and idempotent
-- responses move from each instance's memory into Postgres, so every Cloud Run instance counts the
-- same buckets and a retried request is replayed by whichever instance it reaches.
--
-- Nothing here names a person in the clear: a bucket is an HMAC of its name (which holds an IP
-- address or a user id) under HASH_PEPPER, and a stored response body is encrypted with the field
-- cipher. The worker deletes counters a day after their window and responses after 24 hours.
-- API-only: RLS on, no client grants.
create table private.rate_limits (
  bucket       bytea not null,
  window_start timestamptz not null,
  window_end   timestamptz not null,
  count        integer not null default 1,
  primary key (bucket, window_start),
  constraint rate_limits_bucket_chk check (octet_length(bucket) = 32),
  constraint rate_limits_window_chk check (window_end > window_start),
  constraint rate_limits_count_chk check (count >= 1)
);
create index rate_limits_window_end_idx on private.rate_limits (window_end);

create table private.idempotency_keys (
  user_id      uuid not null references auth.users (id) on delete cascade,
  key          uuid not null,
  request_hash text not null,
  status_code  smallint,
  content_type text,
  body_enc     bytea,
  created_at   timestamptz not null default now(),
  primary key (user_id, key),
  constraint idempotency_keys_hash_chk check (request_hash ~ '^[0-9a-f]{64}$'),
  -- In flight: nothing stored yet. Done: a status and the encrypted body (content type optional).
  constraint idempotency_keys_done_chk check (
    (status_code is null and body_enc is null and content_type is null)
    or (status_code between 100 and 499 and body_enc is not null)
  )
);
create index idempotency_keys_created_idx on private.idempotency_keys (created_at);

alter table private.rate_limits enable row level security;
alter table private.idempotency_keys enable row level security;
revoke all on private.rate_limits from public, anon, authenticated;
revoke all on private.idempotency_keys from public, anon, authenticated;

comment on table private.rate_limits is 'T1.7: fixed-window request counts per hashed bucket, shared by every API instance';
comment on table private.idempotency_keys is 'T1.7: claimed Idempotency-Keys and their encrypted responses, kept 24 hours';
