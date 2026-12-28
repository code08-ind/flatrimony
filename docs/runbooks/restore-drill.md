# Backup restore drill (T6.10)

NFR-REL-02 asks for daily backups kept at least 7 days and a restore procedure tested once a
quarter. docs/03 §16 sets the targets: RPO ≤ 24 h at launch (≤ 5 min with point-in-time recovery),
RTO ≤ 4 h. This runbook is the procedure; `scripts/restore-drill.mjs` checks the restored copy (and
can do a logical dump-and-restore itself), and prints a report to paste into the log at the end.

**Status:** the procedure and the script are done and were run locally (log below). The quarterly
drill on staging or production is **Blocked** until the Supabase projects exist on the paid plan
(daily backups need it; T1.10, T6.8).

## What the script checks

It compares the copy (`--target-url`) with the source (`--source-url`):

- for the app's schemas (`public`, `private`, `ref`), by definition, not just by count: tables
  with their row-level security (and forced RLS), views, policies, functions, triggers,
  constraints, indexes, and what `anon` and `authenticated` may do on tables and functions;
- every table of `public`, `private`, `ref`, `auth`, `storage` and `supabase_migrations` exists,
  with its row count, and the sequences' values;
- the extensions, and the full migration history (and whether it reaches the repo's newest);
- with `--run-tests`, the API's database integration tests pass against the copy;
- the time to a usable copy against the 4-hour RTO.

From a dump, row counts and sequences must match exactly (`--allow-drift` lists them instead).
With `--verify-only` they are listed, not compared, because a backup is older than the live
database; differences that later migrations explain are notes too.

Safety: it refuses a target that is the source. To restore, it refuses a target with app tables,
members (`auth.users`) or migration history, and checks that `--target-psql` reaches the same
database as `--target-url`. `--run-tests` writes test rows, so with `--verify-only` it also needs
`--scratch-confirm <the target's host>`. The report has names, counts and timings only. The dump
holds personal data: it goes to a private temporary folder and is deleted on exit, on failure and
on Ctrl+C.

Known limit: the Supabase CLI takes the source URL, password included, on its command line, where
other users of the same machine can see it while the dump runs. Run the drill from your own
machine, not a shared one. The target's password goes to psql through `PGPASSWORD`.

## Found by the first drill: privileges after a logical restore

A new Supabase project's default privileges give `anon`, `authenticated` and `service_role` every
right on each table, sequence and function created in `public`. `pg_dump` writes only the grants
that differ from Postgres's own defaults, so restoring a logical dump into a new project quietly
undoes the migrations' revokes. In the first local drill, the tables whose migrations revoke those
roles became fully writable by `anon` and `authenticated` again (row-level security still applied). The script now revokes those roles
in the app schemas after the schema and applies the dump's own GRANT and REVOKE lines again. **Any
manual logical restore must do the same**, then check with `--verify-only`. Supabase's own
restore of a daily backup copies the database files, privileges included (the check confirms it).

## The quarterly drill (staging, then production)

Before the first one, check in the dashboard that the project's daily backups are **physical**
(Supabase: needed for restoring to a new project; daily backups are physical from Postgres
15.8.1.079 on).

1. **Restore the latest daily backup into a new project.** In the Supabase dashboard: Database →
   Backups → _Restore to a new project_ (the exact menu is unverified until someone has done it on
   the paid plan). The new project is in the same region as the source. Name it, for example,
   `flatrimony-restore-drill-2027q1`, and note the time you start.
2. **Verify it.** With both connection strings in your shell (direct connections, not the pooler;
   never paste them into a ticket or chat):

   ```bash
   node scripts/restore-drill.mjs --source-url "$PROD_DB_URL" --target-url "$DRILL_DB_URL" --verify-only --restore-started 2027-01-15T10:00:00+05:30 --report drill.md
   ```

   Expect PASS, with notes for the rows written since the backup.

3. **Smoke it.** Run the API's database integration tests against the copy (they add and remove
   their own test rows), confirming the host so they cannot run against anything else:

   ```bash
   node scripts/restore-drill.mjs --source-url "$PROD_DB_URL" --target-url "$DRILL_DB_URL" --verify-only --run-tests --scratch-confirm db.<drill project ref>.supabase.co
   ```

4. **Record it** in the log below: date, who, the backup's time, the time to a usable copy, the
   report's result. Anything that failed becomes a task in docs/07.
5. **Delete the scratch project** (it holds real members' data), and check it is gone.

Once a year, or after a big schema change, also run the **dump-and-restore** variant into a new,
empty project. It checks that Supabase's logical backup restores cleanly and compares every row:

```bash
node scripts/restore-drill.mjs --source-url "$STAGING_DB_URL" --target-url "$EMPTY_PROJECT_DB_URL" --run-tests
```

`psql` must be on the PATH (or pass `--target-psql` as a JSON array), and Docker must be running
(the Supabase CLI runs `pg_dump` in a container).

## Restoring for real (data loss)

docs/03 §12.3: the database is forward-fix only. For data loss, restore a backup (or a point in
time, once PITR is on) into a **new** project and check it with `--verify-only` as above. Then
either copy the lost rows back into production with a reviewed SQL script, or, if production
itself is lost, switch over to the new project. A restore to a new project brings the database
only; the switch-over also needs:

- **Storage files.** Backups hold the `storage.objects` rows, not the files (photos, videos,
  move-in log photos). The files stay in the old project's Storage and in R2 (docs/03 §16:
  versioning where supported); copy them across, or the rows point at nothing.
- **Auth settings and API keys**: the email and Google providers, the Send Email hook to the API and its secret
  (docs/runbooks/supabase-auth-settings.md), the JWT settings; the new project has new keys.
- **Database settings and extensions** set outside migrations, Realtime settings, and the
  passwords of any custom roles (reset them after restoring a daily backup).
- **The services**: the API, worker, web and admin get the new project's URL and keys (Secret
  Manager, then a redeploy).
- **Scheduled database jobs**: none today (the app uses no pg_cron or pg_net), but if any are added
  they start running in a restored copy at once; disable them in drill copies.

Tell members only what the incident runbook says (docs/runbooks/security-incident.md, if personal
data was affected).

## Running it locally

A second local Supabase stack is the scratch project: `supabase init` in a temporary folder, change
its ports (for example 543xx to 553xx), turn the seed off, `supabase start`. Then, with the main
stack migrated:

```bash
node scripts/restore-drill.mjs --source-url postgresql://postgres:postgres@127.0.0.1:54322/postgres --target-url postgresql://postgres:postgres@127.0.0.1:55322/postgres --target-psql '["docker","exec","-i","supabase_db_drill","psql","-U","postgres"]' --run-tests
```

`supabase db reset` in the scratch folder empties it for another run; `supabase stop` there removes
it.

## Log

| Date       | Who            | Where                                                                | Backup                                                                   | Time to a usable copy                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | -------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-08 | Claude (T6.10) | Local stack → a second local stack (dump and restore, `--run-tests`) | A dump taken by the script (synthetic data: the seed and 5 test members) | 10 s (dump 6 s, restore 0.4 s, integration tests 4 s) | First run FAIL: the restored copy gave `anon` and `authenticated` all rights on the tables the migrations revoke them from (see "Found by the first drill"); bracket-only differences in check constraints. After the fix PASS: 93 tables, 234 rows, 32 migrations; 178 integration tests passed on the copy. Also checked: a non-empty target, the source as target and a `--target-psql` that reaches another database are refused; a dropped policy and an added `anon` grant in the copy are reported as problems |
