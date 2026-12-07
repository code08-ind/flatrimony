# Infrastructure (Terraform)

`envs/staging` defines the Google Cloud side of staging (docs/03 §4.2, T1.10): APIs, Artifact Registry,
service accounts, Workload Identity Federation for GitHub Actions, Secret Manager containers, Cloud Run
services (`api`, `web`, `admin`), the `worker` Cloud Run Job, Cloud Scheduler (`worker-tick`,
`worker-daily`) and budget alerts.

**Status: Blocked** until the founder creates the GCP project, billing account and a versioned GCS
state bucket. Nothing here has been applied.

```bash
cd infra/terraform/envs/staging
cp terraform.tfvars.example terraform.tfvars   # fill in project and billing ids
terraform init -backend-config="bucket=<state-bucket>" -backend-config="prefix=staging"
terraform plan
```

After `apply`, copy the `wif_provider` and `deployer_service_account` outputs into the GitHub
`staging` environment (see `.github/workflows/deploy-staging.yml`). Production (`envs/prod`) follows
in T6.8. Routing (Valhalla) is added with T2.9.

## Cloudflare Access for the admin app (T6.3)

`envs/staging/cloudflare.tf` puts the admin app behind Cloudflare Access: staff sign in with the
organisation's identity provider and a second factor (and, optionally, only from listed IP ranges),
and Access adds a signed token to each request. The admin app checks that token on every request
(`apps/admin/lib/server/access.ts`) and refuses everything without one, so the Cloud Run address
itself serves nothing. Terraform passes the application's audience tag to the admin service.

**Blocked** on the Cloudflare account, the Zero Trust team and the admin domain (ADR-0007). Then:

1. Create a Cloudflare API token with Access: Apps and Policies Edit and Zero Trust Lists Edit,
   and export it as `CLOUDFLARE_API_TOKEN` (never in a file).
2. Set `cloudflare_account_id`, `cloudflare_team_domain`, `admin_hostname`, `admin_access_emails`
   (and optionally `admin_access_ip_ranges`) in `terraform.tfvars`, then `terraform apply`.
3. Point `admin_hostname` at the admin service through Cloudflare (proxied DNS).
4. Check: the admin URL asks for the Access sign-in; the admin service's run.app URL answers 403.

Staff app roles still come from `private.staff_roles` (T6.1); Access decides who may reach the app.
