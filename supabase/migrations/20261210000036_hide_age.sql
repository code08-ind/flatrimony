-- FR-PRIV-04 (P1): a member may hide their age from other members (Discover cards and profile
-- detail show no age). Their own profile still shows it; the date of birth is unchanged and still
-- used for the 18+ check. Expand-only: a new column with a default.
alter table public.profiles
  add column hide_age boolean not null default false;

comment on column public.profiles.hide_age is
  'FR-PRIV-04: when true, other members are not shown this member''s age';
