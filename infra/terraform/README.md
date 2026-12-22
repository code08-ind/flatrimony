# Infrastructure (Terraform)

`modules/platform` defines one environment's Google Cloud side (docs/03 §4.2): APIs, Artifact
Registry, service accounts, Workload Identity Federation for GitHub Actions, Secret Manager
containers, Cloud Run services (`api`, `web`, `admin`, `routing`), the `worker` Cloud Run Job,
Cloud Scheduler (`worker-tick`, `worker-daily`), budget alerts, monitoring and Cloudflare Access.
`envs/staging` (T1.10) and `envs/prod` (T6.8) call it with their own state, variables and settings.
They differ only in:

|                                        | staging                                       | production                                                       |
| -------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| Who may deploy (WIF)                   | `main`, from the GitHub `staging` environment | a `v*` tag, from the `production` environment (founder approval) |
| Deletion protection (services, worker) | off                                           | on                                                               |
| API minimum instances                  | 0                                             | `api_min_instances` (0 or 1, docs/03 §4.2)                       |
| `APP_ENV`, names                       | staging                                       | production                                                       |

**Status: Blocked** until the founder creates the GCP project, billing account and a versioned GCS
state bucket. Nothing here has been applied.

```bash
cd infra/terraform/envs/staging
cp terraform.tfvars.example terraform.tfvars   # fill in project and billing ids
terraform init -backend-config="bucket=<state-bucket>" -backend-config="prefix=staging"
terraform plan
```

After `apply`, copy the `wif_provider` and `deployer_service_account` outputs into the GitHub
`staging` environment (see `.github/workflows/deploy-staging.yml`). Production is the same in
`envs/prod` (`prefix=prod`); its pipeline and one-time setup: docs/runbooks/release.md.

## Settings of the API, the web and admin apps, and the worker

Set them in `terraform.tfvars` (examples in `terraform.tfvars.example`), then plan and apply.
**Terraform owns the whole list:** anything added with `gcloud run services update` is removed by the
next apply.

| Variable                        | What it sets                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `api_env`, `web_env`            | Plain settings of the API (`apps/api/src/env.ts`) and the web app (`apps/web/lib/server/config.ts`) |
| `api_secrets`, `web_secrets`    | Which Secret Manager secrets each mounts, under the secret's own name                               |
| `admin_env`, `admin_secrets`    | The same for the admin app (`apps/admin/lib/server/config.ts`)                                      |
| `texting_env`, `video_provider` | The worker's copy of the texting and 100ms settings; keep them equal to the API's                   |
| `supabase_url`, `web_app_url`   | The worker's Supabase project and web origin                                                        |
| `push_provider`                 | `"expo"` makes the worker send push notifications; empty, they are mocked                           |
| `push_access_token`             | `true` mounts `EXPO_ACCESS_TOKEN` on the worker (when the Expo project enforces push security)      |

- **Secrets never go in `terraform.tfvars`.** `api_env`, `web_env` and `admin_env` refuse
  every name in `secret_ids`, and any name that ends like a secret (`..._KEY`, `..._TOKEN`, `..._SECRET`), except
  the public keys the browser receives (`SUPABASE_ANON_KEY`, and the web app's Maps key).
- **Value first, then the name.** Every secret in `secret_ids` is created empty, and Cloud Run cannot
  start a revision that mounts a secret with no version. Add the value to Secret Manager, then add
  the name to `api_secrets`, `web_secrets` or `admin_secrets`, or set `push_access_token`.
- `web_secrets` and `admin_secrets` accept only `WEB_PROXY_SECRET`. The API has no access to
  `EXPO_ACCESS_TOKEN`; the worker gets it only with `push_access_token = true`.
- **In production, an apply does not move traffic.** Releases pin traffic to one revision, so the
  revision an apply creates serves nobody until the next release (docs/runbooks/release.md).

## Monitoring and alerts (T6.9)

`modules/platform/monitoring.tf` and `dashboard.tf` (both environments): alerts on API server errors (over 2% for 5
minutes), latency (p95 over 800 ms for 10 minutes) and uptime (`/healthz` from 2 regions for 3
minutes), dead jobs, a stopped worker (no finished run for 30 minutes) and the job backlog (over
30 minutes), SOS and new or escalated safety reports, and OTP SMS sent over
`otp_sms_alert_per_10min` (once the founder sets it); and the operations dashboard. Alerts go to
`alert_email`; the urgent ones also push to the Google Cloud mobile app's channels in
`alert_mobile_channel_ids`. What each one means: docs/runbooks/monitoring.md.

## Cloudflare Access for the admin app (T6.3)

`modules/platform/cloudflare.tf` puts the admin app behind Cloudflare Access: staff sign in with the
organisation's identity provider (only that one) and a second factor (and, optionally, only from
listed IP ranges), and Access adds a signed token to each request. The admin app checks that token
on every request (`apps/admin/lib/server/access.ts`) and refuses everything without one except
Next.js's public build assets (`/_next/static/*`, the favicon: scripts and styles, no data).
Terraform passes the application's audience tag to the admin service. The admin API also checks
each staff member's role itself (T6.2).

**Blocked** on the Cloudflare account, the Zero Trust team, the identity provider and the admin
domain (ADR-0007), and on one decision below.

### Decision: how `admin.<domain>` reaches the admin service

Cloud Run domain mappings are not offered in asia-south1 (Mumbai), and a proxied CNAME to a
`*.run.app` address is not routed by Google. One of these is needed (founder decision, with
ADR-0007; costs to check at the time):

- **A global external HTTPS load balancer** with a serverless network endpoint group for the admin
  service, its ingress set to the load balancer only, and a Cloud Armor policy that admits only
  Cloudflare's IP ranges. The run.app address then serves nothing at all. A load balancer has a
  monthly cost.
- **A Cloudflare Tunnel** (`cloudflared`) to the service: no load balancer, but one more process
  to run.

Either way, set the admin service's `TRUST_PROXY_HOPS` to count the hops in front of it, so staff
are not counted as one IP in the API's per-IP limits.

### The identity provider and the second factor

The policy requires a second factor, read from the identity provider's `amr` claim. Use a provider
that reports it, such as Okta or Microsoft Entra ID with MFA, and set its Zero Trust login method id
as `admin_access_idp_id`. Cloudflare's one-time email PIN and plain Google sign-in do not report a
second factor: with them every staff member would be refused.

### Steps

1. Create a Cloudflare API token that can edit Access applications and policies and Zero Trust
   lists on the account (check the permission names in the dashboard), and export it as
   `CLOUDFLARE_API_TOKEN` (never in a file). Terraform may need it for a plan of staging even
   before Access is set up (the provider is configured either way).
2. Set `cloudflare_account_id`, `cloudflare_team_domain`, `admin_hostname`, `admin_access_idp_id`,
   `admin_access_emails` (and optionally `admin_access_ip_ranges`) in `terraform.tfvars`, then
   `terraform apply`. A plan stops with a clear message if the emails, the team or the identity
   provider are missing.
3. Route `admin_hostname` to the admin service as decided above.
4. Check: the admin URL asks for the Access sign-in and the second factor; a staff member gets in;
   the run.app address answers 403 (or nothing, with the load balancer) for any page.

Staff app roles still come from `private.staff_roles` (T6.1); Access decides who may reach the app.
