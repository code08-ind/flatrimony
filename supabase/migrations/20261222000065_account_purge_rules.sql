-- 0065 — Rules that stopped an account's purge (FR-PRIV-02, docs/04 §12).
--
-- Deleting an account sets references to it (and to its listings) to null. Three rules refused that,
-- so the purge of such a member failed on every attempt:
--   * a locked move-in log refuses any change to its items, also "added by" becoming empty;
--   * an unpaid boost order must name its listing, also once the listing is gone;
--   * a filled replacement request must name who moved in, also once that account is gone.
--
-- Expand-only: one check goes and two rules relax; what the running version writes satisfies both.

-- A locked log stays read-only, except that a purged member's name comes off their photos. The log's
-- hash does not cover who added an item.
create or replace function private.move_in_log_items_locked_chk() returns trigger
  language plpgsql
  set search_path = ''
as $$
declare
  log uuid := coalesce(new.log_id, old.log_id);
begin
  if tg_op = 'UPDATE' and new.added_by is null
     and (to_jsonb(new) - 'added_by') = (to_jsonb(old) - 'added_by') then
    return new;
  end if;
  if exists (select 1 from public.move_in_logs where id = log and locked_at is not null) then
    raise exception 'the move-in log is locked' using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

-- An unpaid boost order whose listing is deleted can never be used: it ends as failed.
create function private.purchases_listing_gone() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if old.listing_id is not null and new.listing_id is null and new.status = 'created' then
    new.status := 'failed';
  end if;
  return new;
end;
$$;
create trigger purchases_listing_gone before update of listing_id on public.purchases
  for each row execute function private.purchases_listing_gone();

alter table public.replacement_requests drop constraint replacement_requests_filled_chk;
