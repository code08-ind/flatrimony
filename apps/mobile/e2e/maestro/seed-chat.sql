-- Between Android journey 4's two parts (CI only; the database is thrown away afterwards): Kavya
-- (journey 4a) is DigiLocker-verified, and matched with Meera (journey 2, verified, with a live room)
-- for that room, with a first message from Meera. A real verification needs the consent page in
-- the emulator's browser, which journey 2 already covers; here it is set directly.

begin;
-- Verified without an identity record: the consistency triggers are off for this transaction.
set local session_replication_role = replica;
update public.profiles set is_identity_verified = true, verified_gender = 'female'
 where display_name = 'Kavya';
commit;

with k as (select id from public.profiles where display_name = 'Kavya'),
     m as (select p.id, l.id as listing_id
             from public.profiles p join public.listings l on l.owner_id = p.id and l.deleted_at is null
            where p.display_name = 'Meera' limit 1),
     made as (
       insert into public.matches (user_a, user_b, kind, listing_id, score, breakdown, status)
       select least(k.id, m.id), greatest(k.id, m.id), 'room', m.listing_id, 88,
              '{"score": 88, "agreements": [], "perAttribute": {}}'::jsonb, 'matched'
         from k, m
       returning id
     )
insert into public.messages (match_id, sender_id, body, client_id)
select made.id, m.id, 'Hi Kavya! When can you visit?', gen_random_uuid() from made, m;

-- Fail loudly if the seed found nobody (the journeys' names changed).
do $$
begin
  if not exists (select 1 from public.messages where body = 'Hi Kavya! When can you visit?') then
    raise exception 'seed-chat: Kavya or Meera (with a room) not found';
  end if;
end $$;
