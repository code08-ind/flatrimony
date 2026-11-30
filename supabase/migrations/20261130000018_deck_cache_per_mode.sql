-- 0018 — One cached deck per member and mode (T4.4 review; docs/04 §15.13).
--
-- 0016 keyed deck_cache by member only, so switching between the rooms and people decks rebuilt
-- the whole deck each time (the candidate query and 300 members). Each mode now keeps its own.

alter table public.deck_cache drop constraint deck_cache_pkey;
alter table public.deck_cache add primary key (user_id, mode);
