-- FR-HOME-04 (v1.2): the house agreement of a stay — quiet hours, guests, cleaning, bills,
-- groceries, notice period and the deposit shares, signed in the app by everyone living there.
-- Versioned: a change is a new version, and only the latest one can be signed.
--
-- docs/04 §6.8, with these changes: `created_by` is set null when that account is purged (so a
-- member's deletion never fails on an agreement they proposed); `terms` must be a JSON object (the
-- API validates its shape); a signature is only ever by a member of the agreement's stay.
-- API-only: RLS on, no client grants.
create table public.house_agreements (
  id         uuid primary key default gen_random_uuid(),
  stay_id    uuid not null references public.stays (id) on delete cascade,
  version    smallint not null,
  terms      jsonb not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (stay_id, version),
  constraint house_agreements_version_chk check (version >= 1),
  constraint house_agreements_terms_chk check (jsonb_typeof(terms) = 'object')
);

create table public.agreement_signatures (
  agreement_id uuid not null references public.house_agreements (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  signed_at    timestamptz not null default now(),
  primary key (agreement_id, user_id)
);
create index agreement_signatures_user_idx on public.agreement_signatures (user_id);

-- Only someone who lives (or lived) in the stay signs its agreement.
create function private.agreement_signer_is_member() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.house_agreements a
      join public.stay_members sm on sm.stay_id = a.stay_id
     where a.id = new.agreement_id and sm.user_id = new.user_id
  ) then
    raise exception 'only a member of the stay signs its agreement' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger agreement_signatures_member
  before insert or update on public.agreement_signatures
  for each row execute function private.agreement_signer_is_member();

alter table public.house_agreements enable row level security;
alter table public.agreement_signatures enable row level security;
revoke all on public.house_agreements, public.agreement_signatures from public, anon, authenticated;

comment on table public.house_agreements is 'FR-HOME-04: versioned house agreement of a stay';
comment on table public.agreement_signatures is 'FR-HOME-04: who signed which agreement version';
