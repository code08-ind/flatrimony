-- T4.7: removes what discovery-seed.sql and the runner made: the seeded members (phones starting
-- 9150, not Indian mobile numbers) and the runner's signed-in viewers (tagged perf_viewer in their
-- app metadata; never chosen by phone number), with everything that hangs off them. Triggers stay
-- on, so the users' rows go with them through their foreign keys, as when an account is purged;
-- listings are soft-deleted first, as the API does, which their triggers ask for.

begin;

create temporary table perf_users on commit drop as
select id from auth.users
 where phone like '9150%' or raw_app_meta_data ->> 'perf_viewer' = 'true';

update public.listings set deleted_at = now()
 where owner_id in (select id from perf_users) and deleted_at is null;
delete from public.listings where owner_id in (select id from perf_users);
delete from auth.users where id in (select id from perf_users);

commit;
