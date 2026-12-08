-- 0033 — The Phase 0 waitlist (T0.4; spec §11 "Validate"; docs/05 §8.23; docs/04 §15.27).
--
-- private.waitlist: people who want Flatrimony before it opens, from the landing page. Anyone may
-- join without an account, through the API only (POST /v1/waitlist). The mobile number or email
-- address is personal data: it is kept encrypted with FIELD_ENCRYPTION_KEY (contact_enc, bound to
-- its hash) and is found again only by its HMAC (contact_hash, HASH_PEPPER), so joining twice
-- updates one row. It is used only to tell people when Flatrimony opens in their area (the notice
-- next to the form, whose version is kept per row). How long entries are kept waits on the
-- founder and the lawyer (T0.15); nothing is purged yet.

create table private.waitlist (
  id              uuid primary key default gen_random_uuid(),
  contact_kind    text not null,
  contact_hash    bytea not null,
  contact_enc     bytea not null,
  persona         text not null,
  -- A ref.areas slug, or null for "somewhere else". Not a foreign key: an area may be renamed or
  -- retired later without touching who asked for it.
  area_slug       text,
  budget          text,
  locale          text not null,
  notice_version  text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint waitlist_contact_hash_uq unique (contact_hash),
  constraint waitlist_contact_kind_chk check (contact_kind in ('phone', 'email')),
  constraint waitlist_contact_hash_len_chk check (octet_length(contact_hash) = 32),
  constraint waitlist_persona_chk check (persona in ('professional', 'student', 'women_only', 'relocating')),
  constraint waitlist_area_slug_chk check (area_slug is null
    or (char_length(area_slug) <= 64 and area_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')),
  constraint waitlist_budget_chk check (budget is null or budget in
    ('under_10k', '10k_15k', '15k_20k', '20k_25k', '25k_35k', 'over_35k')),
  constraint waitlist_locale_chk check (locale in ('en', 'hi')),
  constraint waitlist_notice_version_chk check (char_length(notice_version) between 1 and 64)
);
-- Counting who asked where (the founder's validation target, spec §11).
create index waitlist_area_idx on private.waitlist (area_slug, created_at);

alter table private.waitlist enable row level security;
revoke all on private.waitlist from public, anon, authenticated;

comment on table private.waitlist is
  'Phase 0 waitlist (T0.4): contact encrypted (contact_enc) and found by its HMAC (contact_hash); API only.';
comment on column private.waitlist.contact_enc is
  'The mobile number (+91…) or email address, encrypted with FIELD_ENCRYPTION_KEY, bound to contact_hash.';
