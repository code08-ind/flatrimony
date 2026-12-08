# Releasing to production (T6.8)

How a version reaches production (docs/03 §10.3, §12), what the pipeline checks, and how to roll
back. The pipeline is `.github/workflows/deploy-production.yml`; the infrastructure is
`infra/terraform/envs/prod` (the same module as staging).

**Status: Blocked** until the founder creates the production accounts: the GCP project
`flatrimony-prod` with billing and a state bucket, the paid Supabase project (Mumbai), the domain
(ADR-0007), the Expo account, and the GitHub `production` environment. Nothing has been applied or
deployed; the workflow is skipped until `PRODUCTION_ENABLED` is `true`.

## One-time setup (founder)

1. Create the GCP project, billing and a versioned GCS bucket for state. Then:

   ```bash
   cd infra/terraform/envs/prod
   cp terraform.tfvars.example terraform.tfvars
   terraform init -backend-config="bucket=<state-bucket>" -backend-config="prefix=prod"
   terraform plan
   ```

   Review the plan, then `terraform apply`. Add the secret values in Secret Manager (one version
   each; names in `secret_ids`).
2. In GitHub → Settings → Environments, create `production`:
   - **Required reviewers: the founder** (the approval gate). Untick "allow administrators to
     bypass".
   - Deployment branches and tags: tags matching `v*` only.
   - Secrets and variables as listed at the top of `deploy-production.yml`; `wif_provider` and
     `deployer_service_account` come from `terraform output`.
3. Branch protection on `main`: require the `migration-safety` check too.
4. Set `PRODUCTION_ENABLED` to `true`.

Workload Identity Federation only lets a job in the `production` environment, started by a `v*`
tag of this repository, deploy production; staging only from `main` in the `staging` environment.

## Releasing

1. Staging has run the commit for a while, and its alerts are quiet.
2. Tag it on `main` with the next version (docs/03 §12.1) and push the tag:

   ```bash
   git tag -a v1.4.0 -m "v1.4.0"
   git push origin v1.4.0
   ```

   A release that drops or renames something old (a **contract migration**, docs/03 §11) needs
   `contract-migration` in the tag message, and only after the previous release stopped using it.
3. GitHub asks the founder to approve the `production` deployment. Then the job:

   | Step | What happens | If it fails |
   | --- | --- | --- |
   | Release on main | The tag is `vX.Y.Z` and on `main` | Nothing changed |
   | Expand-only | `scripts/check-migration-safety.mjs` since the previous tag | Nothing changed |
   | Migrate | `supabase db push` | Fix forward: a new migration (no rollback) |
   | Images | api, web, admin, worker, tagged with the commit and the version | Nothing serves it |
   | Release candidates | New revisions with no traffic, at their `rc` tag URLs; smoke tests on them | Rolled back (no user saw it) |
   | Canary | 10% of the API's traffic for 15 minutes; `scripts/canary-check.mjs` probes the revision and reads its 5xx share and p95 latency every minute (the alert thresholds) | Rolled back |
   | Promote | All traffic to the new api, web and admin; the worker job's new image; smoke tests on the public URLs | Rolled back |
   | Marker and notes | A `deploy.completed` log entry, the GitHub release with generated notes | — |
   | Mobile | EAS Update to 10% of the production channel (the `--rollout-percentage` flag is unchecked until the first run with the Expo account) | Republish the previous update |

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

## Not done yet

- Source maps to Sentry and release names in Sentry (Sentry is not set up).
- Terraform plan on pull requests and apply from CI (docs/03 §10.6): Terraform is applied by hand
  until the projects exist; CI checks formatting and validates both environments.
- Per-pull-request preview environments (docs/03 §4.1).
