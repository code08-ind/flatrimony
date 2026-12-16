-- 0056 — An indexed near-duplicate photo search (T3.8 follow-up; docs/04 §15.8, §15.47).
--
-- The automatic listing checks look for another owner's photo within 6 bits (of 64) of each photo
-- of the listing being written. That compared every photo hash with every other one: fine at
-- launch, slow as listings grow, and it runs on every listing photo write.
--
-- Multi-index hashing: the 64-bit hash is cut into four 16-bit bands. If two hashes differ in at
-- most 6 bits, the differences cannot be spread 2+ per band over all four bands, so at least one
-- band differs in at most 1 bit (pigeonhole: floor(6 / 4) = 1). Each band is indexed; a lookup asks
-- for the band itself and its 16 one-bit variants, and only those candidates get the exact
-- bit_count. Same answers as before, a small fraction of the rows read. A threshold of 8 bits or
-- more would need two-bit variants (the API refuses that at start-up).
--
-- Expand-only: generated columns, indexes and a helper function.

alter table public.listing_media
  add column phash_b0 integer generated always as ((substring(phash from 1 for 16))::bit(16)::integer) stored,
  add column phash_b1 integer generated always as ((substring(phash from 17 for 16))::bit(16)::integer) stored,
  add column phash_b2 integer generated always as ((substring(phash from 33 for 16))::bit(16)::integer) stored,
  add column phash_b3 integer generated always as ((substring(phash from 49 for 16))::bit(16)::integer) stored;

create index listing_media_phash_b0_idx on public.listing_media (phash_b0) where kind = 'photo' and phash is not null;
create index listing_media_phash_b1_idx on public.listing_media (phash_b1) where kind = 'photo' and phash is not null;
create index listing_media_phash_b2_idx on public.listing_media (phash_b2) where kind = 'photo' and phash is not null;
create index listing_media_phash_b3_idx on public.listing_media (phash_b3) where kind = 'photo' and phash is not null;

-- A band and its 16 one-bit variants (the values within 1 bit of it).
create function private.phash_band_near(v integer)
returns integer[]
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select array[v] || array(select v # (1 << i) from generate_series(0, 15) as i)
$$;

revoke all on function private.phash_band_near(integer) from public, anon, authenticated;

comment on function private.phash_band_near(integer) is
  'The 16-bit hash band and its one-bit variants: the indexed candidates of a near-duplicate photo search (docs/04 §15.47).';
