# Releasing to production (T6.8)

How a version reaches production (docs/03 §10.3, §12), what the pipeline checks, and how to roll
back. The pipeline is `.github/workflows/deploy-production.yml`; the infrastructure is
`infra/terraform/envs/prod` (the same module as staging).

**Status: Blocked** until the founder creates the production accounts: the GCP project
`flatrimony-prod` with billing and a state bucket, the paid Supabase project (Mumbai), the domain
(ADR-0007), the Expo account, and the GitHub `production` environment. Nothing has been applied or
deployed; the workflow is skipped until `PRODUCTION_ENABLED` is `true`.

## One-time setup (founder)

The GitHub and Terraform steps below that are not done yet are tracked as S7–S9 in docs/07
(founder's actions, checked at the go/no-go review, T7.5).

1. Create the GCP project, billing and a versioned GCS bucket for state. Then:

   ```bash
   cd infra/terraform/envs/prod
   cp terraform.tfvars.example terraform.tfvars
   terraform init -backend-config="bucket=<state-bucket>" -backend-config="prefix=prod"
   terraform plan
   ```

   Run `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64` once and commit
   the lock file (it pins only the Google provider so far; Cloudflare is added by that command).
   Review the plan, then `terraform apply`. Add the secret values in Secret Manager (one version
   each; names in `secret_ids`).
   Then fill in `api_env`, `web_env`, `admin_env` and their `*_secrets` lists in `terraform.tfvars`
   and apply again, before the first release: the API refuses to start without its settings
   (infra/terraform/README.md).

2. In GitHub → Settings → Environments, create `production`:
   - **Required reviewers: the founder** (the approval gate). Untick "allow administrators to
     bypass".
   - Deployment branches and tags: tags matching `v*` only.
   - Secrets and variables as listed at the top of `deploy-production.yml`; `wif_provider` and
     `deployer_service_account` come from `terraform output`.
     Also create `production-mobile` (tags `v*` only, no reviewer: its job runs only after the
     approved deploy) with the secret `EXPO_TOKEN`. The mobile job installs packages, so it is kept
     apart from the Google credentials.
3. Branch protection on `main`: require the `migration-safety` check too. Protect `v*` tags with a
   ruleset so only maintainers can create them.
4. Set `PRODUCTION_ENABLED` to `true`.

Workload Identity Federation only lets a job of `deploy-production.yml` in the `production`
environment, started by a `v*` tag of this repository, deploy production; staging only from `main`
in the `staging` environment (`deploy-staging.yml`, `routing-build.yml`).

## Releasing

1. Staging has run the commit for a while, and its alerts are quiet. Each production service has
   all its traffic on one revision (the job refuses to start from a split, which would make the
   rollback target unclear).
2. Tag it on `main` with the next version (docs/03 §12.1) and push the tag:

   ```bash
   git tag -a v1.4.0 -m "v1.4.0"
   git push origin v1.4.0
   ```

   A release that drops or renames something old (a **contract migration**, docs/03 §11) needs
   `contract-migration` in the tag message, and only after the previous release stopped using it.

3. GitHub asks the founder to approve the `production` deployment. Then the job:

   | Step               | What happens                                                                                                                                                        | If it fails                                |
   | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
   | Release on main    | The tag is `vX.Y.Z` and on `main`                                                                                                                                   | Nothing changed                            |
   | Expand-only        | `scripts/check-migration-safety.mjs` since the previous tag                                                                                                         | Nothing changed                            |
   | Migrate            | `supabase db push`                                                                                                                                                  | Fix forward: a new migration (no rollback) |
   | Images             | api, web, admin, worker, tagged with the commit and the version                                                                                                     | Nothing serves it                          |
   | Release candidates | New revisions with no traffic, at their `rc` tag URLs; smoke tests on them                                                                                          | Rolled back (no user saw it)               |
   | Canary             | 10% of the API's traffic for 15 minutes; `scripts/canary-check.mjs` probes the revision and reads its 5xx share and p95 latency every minute (the alert thresholds) | Rolled back                                |
   | Promote            | All traffic to the new api, web and admin; the worker job's new image; smoke tests on the public URLs                                                               | Rolled back                                |
   | Marker and notes   | A `deploy.completed` log entry, the GitHub release with generated notes                                                                                             | —                                          |
   | Mobile             | EAS Update to 10% of the production channel (the `--rollout-percentage` flag is unchecked until the first run with the Expo account)                                | Republish the previous update              |

4. Afterwards: watch the dashboard and alerts for an hour. Widen the mobile update to 50%, then
   100%, over the next days (`eas update:edit` with a new rollout percentage, or the Expo
   dashboard), if crash and error numbers stay flat.

## Rolling back

- **Automatically:** any failure from the release candidates on puts api, web and admin back on
  the revisions that served before (and the worker's previous image, if it had changed). The
  database is not rolled back.
- **By hand**, later (docs/03 §12.3):

  ```bash
  gcloud run services update-traffic api --region asia-south1 --to-revisions <previous revision>=100
  gcloud run jobs update worker --region asia-south1 --image <previous image>
  ```

  Revisions are listed in the console or with `gcloud run revisions list --service api`. Do the
  same for `web` and `admin` if they changed.

- **Database:** forward-fix only: a new migration through a new release. Because migrations are
  expand-only, the previous code still works with the new schema, so rolling the code back is
  safe. For data loss, see docs/runbooks/restore-drill.md.
- **Mobile JS:** `eas update:republish` the previous update to the production channel.

## Limits of the checks

- **The canary at low traffic** is mostly its own probes (`/healthz`, `/v1/config` twice a minute),
  which also count in the metrics; Cloud Run metrics arrive a few minutes late, so the last rounds
  see part of the traffic. It fails if the metrics cannot be read 3 rounds in a row.
- **The migration check** catches drops, truncates, deletes, renames, type changes, `set not null`
  and required columns without a default, in DO blocks too. Review by hand: new constraints or
  unique indexes on existing data, dropped policies, revoked grants, newly enabled row-level
  security.

## Not done yet

- The production routing image: no workflow builds or deploys `routing` in production yet (its
  monthly build deploys staging only), so commute previews in production need it done by hand
  (push the staging-built image to the production registry and `gcloud run deploy routing`) until
  a production routing pipeline exists.

- Sentry is off until its DSNs are set, and source maps until its token is ([monitoring.md](monitoring.md)).
- Terraform plan on pull requests and apply from CI (docs/03 §10.6): Terraform is applied by hand
  until the projects exist; CI checks formatting and validates both environments.
- Per-pull-request preview environments (docs/03 §4.1).
