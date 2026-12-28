# One environment's Google Cloud resources (docs/03 §4.2): staging (T1.10) and production (T6.8)
# call this module from infra/terraform/envs/<env>. BLOCKED: needs the founder's GCP projects and
# billing. The two differ only through the variables: who may deploy (WIF), deletion protection,
# the API's minimum instances, and names.
locals {
  # Who may deploy (docs/03 §10.1): this repository, from a job in the matching GitHub environment;
  # staging from main, production from a release tag (v*), after the environment's reviewer approves.
  deploy_conditions = {
    staging    = "assertion.repository == \"${var.github_repository}\" && assertion.ref == \"refs/heads/main\" && assertion.environment == \"staging\""
    production = "assertion.repository == \"${var.github_repository}\" && assertion.ref.startsWith(\"refs/tags/v\") && assertion.environment == \"production\" && assertion.job_workflow_ref.startsWith(\"${var.github_repository}/.github/workflows/deploy-production.yml@\")"
  }

  services = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "iamcredentials.googleapis.com",
    "iam.googleapis.com",
    "sts.googleapis.com",
    "billingbudgets.googleapis.com",
    "monitoring.googleapis.com",
    "logging.googleapis.com",
    # The automatic photo check (IMAGE_MODERATION_PROVIDER=google, T16.3).
    "vision.googleapis.com",
  ])

  service_accounts = {
    api      = "API service"
    worker   = "Worker job and scheduler"
    web      = "Web and admin services"
    routing  = "Routing service (no access to anything)"
    deployer = "GitHub Actions deployer (via WIF)"
  }
}

resource "google_project_service" "apis" {
  for_each           = local.services
  service            = each.value
  disable_on_destroy = false
}

# --- Artifact Registry -------------------------------------------------------
resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = "flatrimony"
  format        = "DOCKER"
  description   = "api, web, admin, worker, routing images"

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 20
    }
  }

  depends_on = [google_project_service.apis]
}

# --- Service accounts (least privilege) ---------------------------------------
resource "google_service_account" "sa" {
  for_each     = local.service_accounts
  account_id   = "${each.key}-sa"
  display_name = each.value
}

# --- Workload Identity Federation for GitHub Actions --------------------------
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github_actions" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-actions"
  display_name                       = "GitHub Actions"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }

  attribute_condition = local.deploy_conditions[var.environment]

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "deployer_wif" {
  service_account_id = google_service_account.sa["deployer"].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

resource "google_artifact_registry_repository_iam_member" "deployer_push" {
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.sa["deployer"].email}"
}

# The deployer rolls revisions and shifts traffic (run.developer), reads the canary's metrics
# (monitoring.viewer) and writes the deploy marker (logging.logWriter; docs/03 §10.3).
resource "google_project_iam_member" "deployer" {
  for_each = toset(["roles/run.developer", "roles/monitoring.viewer", "roles/logging.logWriter"])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:${google_service_account.sa["deployer"].email}"
}

# The deployer must act as the runtime service accounts when rolling revisions.
resource "google_service_account_iam_member" "deployer_act_as" {
  for_each           = toset(["api", "worker", "web", "routing"])
  service_account_id = google_service_account.sa[each.key].name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.sa["deployer"].email}"
}

# --- Secrets (containers only; values are added out of band) ------------------
resource "google_secret_manager_secret" "secrets" {
  for_each  = toset(var.secret_ids)
  secret_id = each.value
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
  depends_on = [google_project_service.apis]
}

locals {
  # Least privilege (docs/03 §4): the worker reads only the secrets it uses.
  # FIELD_ENCRYPTION_KEY: retrying texts to trusted contacts (T5.6) decrypts their numbers and links.
  # HMS_*: closing the rooms of 100ms video tours that ran out of time (T16.4), only with video_provider = "hms".
  # texting_secret_ids: the senders' secrets for those retries (T16.1), only for the providers texting_env turns on.
  texting_secret_ids = concat(
    lookup(var.texting_env, "SMS_PROVIDER", "") == "whatsapp" ? ["WHATSAPP_ACCESS_TOKEN"] : [],
    contains(keys(var.texting_env), "MESSAGE_CENTRAL_CUSTOMER_ID") ? ["MESSAGE_CENTRAL_KEY"] : [],
  )
  # push_secret_ids: Expo's token (T5.7), only with push_access_token = true.
  push_secret_ids = var.push_provider == "expo" && var.push_access_token ? ["EXPO_ACCESS_TOKEN"] : []
  hms_secret_ids  = var.video_provider == "hms" ? ["HMS_ACCESS_KEY", "HMS_APP_SECRET", "HMS_TEMPLATE_ID", "HMS_SUBDOMAIN"] : []
  worker_secret_ids = concat(
    ["DATABASE_URL", "DATABASE_URL_DIRECT", "SUPABASE_SERVICE_ROLE_KEY", "FIELD_ENCRYPTION_KEY"],
    local.hms_secret_ids,
    local.texting_secret_ids,
    local.push_secret_ids,
    local.worker_shared_secret_ids,
  )
  # Settings the worker shares with the API, so each is set once: R2 (an account's purge removes its
  # walkthrough videos), Google Play (refunds made there end what they paid for) and PostHog (usage events
  # are sent by the worker; its project key is public by design, not a secret).
  worker_shared_env = {
    for name in ["R2_ENDPOINT", "R2_REGION", "R2_BUCKET", "PLAY_BILLING_PROVIDER", "GOOGLE_PLAY_PACKAGE_NAME", "POSTHOG_KEY", "POSTHOG_HOST"] :
    name => var.api_env[name] if contains(keys(var.api_env), name)
  }
  worker_shared_secret_ids = [
    for name in ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"] :
    name if contains(var.api_secrets, name)
  ]
  # Secrets the API never reads, so it gets no access to them.
  worker_only_secret_ids = ["EXPO_ACCESS_TOKEN"]
  # The web and admin apps' servers (one service account) hold no database or service-role access, only the proxy secret.
  web_secret_ids = ["WEB_PROXY_SECRET"]
  secret_access = concat(
    [for id in var.secret_ids : [id, "api"] if !contains(local.worker_only_secret_ids, id)],
    [for id in local.worker_secret_ids : [id, "worker"] if contains(var.secret_ids, id)],
    [for id in local.web_secret_ids : [id, "web"] if contains(var.secret_ids, id)],
  )
}

resource "google_secret_manager_secret_iam_member" "runtime_access" {
  for_each = {
    for pair in local.secret_access : "${pair[0]}-${pair[1]}" => pair
  }
  secret_id = google_secret_manager_secret.secrets[each.value[0]].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.sa[each.value[1]].email}"
}

# --- Cloud Run services (scale to zero) ----------------------------------------
# Admin is reachable from the internet so Cloudflare can proxy it; the app checks Access's signed
# token on every request and refuses everything without one but its public build assets
# (apps/admin/lib/server/access.ts; T6.3). How admin.<domain> reaches it: infra/terraform/README.
locals {
  run_services = {
    api   = { sa = "api", min = var.api_min_instances, max = 10, cpu = "1", memory = "512Mi", public = true }
    web   = { sa = "web", min = 0, max = 5, cpu = "1", memory = "512Mi", public = true }
    admin = { sa = "web", min = 0, max = 2, cpu = "1", memory = "512Mi", public = true }
  }

  # Settings from terraform.tfvars: plain values, and the secrets to mount under their own names.
  service_env     = { api = var.api_env, web = var.web_env, admin = var.admin_env }
  service_secrets = { api = var.api_secrets, web = var.web_secrets, admin = var.admin_secrets }
}

resource "google_cloud_run_v2_service" "svc" {
  for_each            = local.run_services
  name                = each.key
  location            = var.region
  deletion_protection = var.deletion_protection
  ingress             = each.value.public ? "INGRESS_TRAFFIC_ALL" : "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"

  template {
    service_account                  = google_service_account.sa[each.value.sa].email
    max_instance_request_concurrency = 80
    scaling {
      min_instance_count = each.value.min
      max_instance_count = each.value.max
    }
    containers {
      image = var.placeholder_image
      resources {
        limits = { cpu = each.value.cpu, memory = each.value.memory }

        # The API processes confirmed photos right after answering (T1.14 media.process, docs/04
        # §15.46): it needs CPU outside requests, or that work waits for the next request.
        cpu_idle = each.key != "api"
      }
      env {
        name  = "APP_ENV"
        value = var.environment
      }
      env {
        # Cloud Run's front end is the one proxy whose X-Forwarded-For entry is trusted (API env).
        # The admin app behind Cloudflare (T6.3) will need the routing chosen in infra/terraform/README
        # counted too, or staff share Cloudflare's IPs in the API's per-IP limits.
        name  = "TRUST_PROXY_HOPS"
        value = "1"
      }
      # The admin app checks Cloudflare Access's token (T6.3): the team and the application's
      # audience tag. Without them, outside local, it refuses every request (fails closed).
      dynamic "env" {
        for_each = each.key == "admin" ? tomap({
          CF_ACCESS_TEAM_DOMAIN = var.cloudflare_team_domain
          CF_ACCESS_AUD         = local.admin_access_aud
        }) : tomap({})
        content {
          name  = env.key
          value = env.value
        }
      }
      # Commute zone previews call the routing service (T2.9).
      dynamic "env" {
        for_each = each.key == "api" ? [google_cloud_run_v2_service.routing.uri] : []
        content {
          name  = "ROUTING_URL"
          value = env.value
        }
      }
      # Settings from api_env, web_env and admin_env. Terraform owns the whole list: anything added with
      # gcloud is removed by the next apply.
      dynamic "env" {
        for_each = lookup(local.service_env, each.key, {})
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = lookup(local.service_secrets, each.key, [])
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.secrets[env.value].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  # CI rolls out new images and moves traffic (canary, rollback); Terraform must not revert them.
  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      template[0].revision,
      template[0].labels,
      template[0].annotations,
      traffic,
      client,
      client_version,
    ]
  }

  depends_on = [google_project_service.apis, google_secret_manager_secret_iam_member.runtime_access]
}

resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  for_each = { for k, v in local.run_services : k => v if v.public }
  name     = google_cloud_run_v2_service.svc[each.key].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# --- Routing service: Valhalla with NCR tiles (docs/03 §4, §10.5; ADR-0008; T2.9) -----
# Private: no public invoker; only the API (previews) and the worker (commute.compute) may call it,
# with Google ID tokens. Ingress stays "all" because neither caller has VPC egress; IAM is the gate
# (docs/03 asks for internal ingress, which needs Direct VPC egress on both callers: later).
resource "google_cloud_run_v2_service" "routing" {
  name                = "routing"
  location            = var.region
  deletion_protection = var.deletion_protection
  ingress             = "INGRESS_TRAFFIC_ALL"

  template {
    service_account = google_service_account.sa["routing"].email
    # Two Valhalla threads (apps/routing): more queued requests would pass the API's 4 s preview
    # timeout.
    max_instance_request_concurrency = 4
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }
    containers {
      image = var.placeholder_image
      resources {
        limits = { cpu = "2", memory = "4Gi" }
      }
    }
  }

  # routing-build.yml (staging) and deploy-production.yml roll out new images; Terraform must not revert them.
  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      template[0].revision,
      template[0].labels,
      template[0].annotations,
      traffic,
      client,
      client_version,
    ]
  }

  depends_on = [google_project_service.apis]
}

resource "google_cloud_run_v2_service_iam_member" "routing_invoker" {
  for_each = toset(["api", "worker"])
  name     = google_cloud_run_v2_service.routing.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.sa[each.key].email}"
}

# --- Worker job + scheduler (docs/04 §11, ADR-0006) ----------------------------
resource "google_cloud_run_v2_job" "worker" {
  name                = "worker"
  location            = var.region
  deletion_protection = var.deletion_protection

  template {
    task_count = 1
    template {
      service_account = google_service_account.sa["worker"].email
      timeout         = "600s"
      max_retries     = 1
      containers {
        image = var.placeholder_image
        resources {
          limits = { cpu = "1", memory = "1Gi" }
        }
        env {
          name  = "APP_ENV"
          value = var.environment
        }
        env {
          name  = "NODE_ENV"
          value = "production"
        }
        # Direct connection (not the pooler): jobs may hold a transaction (docs/03 §5.2).
        env {
          name = "DATABASE_URL_DIRECT"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.secrets["DATABASE_URL_DIRECT"].secret_id
              version = "latest"
            }
          }
        }
        env {
          name  = "ROUTING_URL"
          value = google_cloud_run_v2_service.routing.uri
        }
        # Storage tasks (the photo upload sweep): required outside local (the worker refuses to start).
        dynamic "env" {
          for_each = var.supabase_url != "" ? [var.supabase_url] : []
          content {
            name  = "SUPABASE_URL"
            value = env.value
          }
        }
        env {
          name = "SUPABASE_SERVICE_ROLE_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.secrets["SUPABASE_SERVICE_ROLE_KEY"].secret_id
              version = "latest"
            }
          }
        }
        # Safety text retries (T5.6): the field key and the share page's origin. Without both the
        # worker skips the retries (the API's first try still goes out).
        env {
          name = "FIELD_ENCRYPTION_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.secrets["FIELD_ENCRYPTION_KEY"].secret_id
              version = "latest"
            }
          }
        }
        # Closing the rooms of video tours that ran out of time (T16.4).
        dynamic "env" {
          for_each = var.video_provider == "hms" ? ["hms"] : []
          content {
            name  = "VIDEO_PROVIDER"
            value = env.value
          }
        }
        # Who sends the safety text retries (T16.1): WhatsApp, with Message Central SMS as the fallback.
        dynamic "env" {
          for_each = var.texting_env
          content {
            name  = env.key
            value = env.value
          }
        }
        # R2 and Google Play, as set on the API.
        dynamic "env" {
          for_each = local.worker_shared_env
          content {
            name  = env.key
            value = env.value
          }
        }
        # Push notifications (T5.7): without this the worker's pushes are mocked.
        dynamic "env" {
          for_each = var.push_provider != "" ? [var.push_provider] : []
          content {
            name  = "PUSH_PROVIDER"
            value = env.value
          }
        }
        dynamic "env" {
          for_each = concat(local.hms_secret_ids, local.texting_secret_ids, local.push_secret_ids, local.worker_shared_secret_ids)
          content {
            name = env.value
            value_source {
              secret_key_ref {
                secret  = google_secret_manager_secret.secrets[env.value].secret_id
                version = "latest"
              }
            }
          }
        }
        # Error reports (docs/runbooks/monitoring.md): the API's project, so that both are in one place.
        dynamic "env" {
          for_each = lookup(var.api_env, "SENTRY_DSN", "") != "" ? [var.api_env["SENTRY_DSN"]] : []
          content {
            name  = "SENTRY_DSN"
            value = env.value
          }
        }
        dynamic "env" {
          for_each = var.web_app_url != "" ? [var.web_app_url] : []
          content {
            name  = "WEB_APP_URL"
            value = env.value
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_project_service.apis, google_secret_manager_secret_iam_member.runtime_access]
}

# Cloud Scheduler starts the job as worker-sa with `containerOverrides.args` (tick/daily), which
# needs run.jobs.runWithOverrides: roles/run.invoker alone answers 403.
resource "google_cloud_run_v2_job_iam_member" "worker_invoker" {
  name     = google_cloud_run_v2_job.worker.name
  location = var.region
  role     = "roles/run.jobsExecutorWithOverrides"
  member   = "serviceAccount:${google_service_account.sa["worker"].email}"
}

locals {
  schedules = {
    worker-tick  = { cron = "*/5 * * * *", mode = "tick" }
    worker-daily = { cron = "30 2 * * *", mode = "daily" } # 02:30 IST
  }
}

resource "google_cloud_scheduler_job" "worker" {
  for_each  = local.schedules
  name      = each.key
  region    = var.region
  schedule  = each.value.cron
  time_zone = "Asia/Kolkata"

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.worker.name}:run"
    body = base64encode(jsonencode({
      overrides = { containerOverrides = [{ args = [each.value.mode] }] }
    }))
    headers = { "Content-Type" = "application/json" }
    oauth_token {
      service_account_email = google_service_account.sa["worker"].email
    }
  }

  depends_on = [google_project_service.apis]
}

# --- Budget alerts at 50 / 80 / 100 % (docs/03 §4.2) ---------------------------
data "google_project" "this" {}

resource "google_billing_budget" "monthly" {
  count           = var.billing_account_id != "" && var.monthly_budget_inr != null ? 1 : 0
  billing_account = var.billing_account_id
  display_name    = "flatrimony-${var.environment} monthly"

  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
  }

  amount {
    specified_amount {
      currency_code = "INR"
      units         = tostring(var.monthly_budget_inr)
    }
  }

  dynamic "threshold_rules" {
    for_each = [0.5, 0.8, 1.0]
    content {
      threshold_percent = threshold_rules.value
    }
  }
}
