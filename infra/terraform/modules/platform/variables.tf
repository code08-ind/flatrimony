variable "environment" {
  description = "staging or production: the services' APP_ENV, who may deploy, and resource names."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "project_id" {
  description = "GCP project id (flatrimony-staging or flatrimony-prod). Created by the founder."
  type        = string
}

variable "deletion_protection" {
  description = "Refuse to destroy the Cloud Run services and the worker job (on in production)."
  type        = bool
  default     = false
}

variable "api_min_instances" {
  description = "The API's minimum instances (docs/03 §4.2: 0 in staging, 0 or 1 in production, decided by latency; 1 costs an always-on instance)."
  type        = number
  default     = 0

  validation {
    condition     = contains([0, 1], var.api_min_instances)
    error_message = "api_min_instances must be 0 or 1 (docs/03 §4.2)."
  }
}

variable "region" {
  description = "All compute stays in Mumbai (docs/03 §1, NFR-PRIV-01)."
  type        = string
  default     = "asia-south1"
}

variable "github_repository" {
  description = "owner/repo allowed to deploy through Workload Identity Federation."
  type        = string
  default     = "code08-ind/flatrimony"
}

variable "billing_account_id" {
  description = "Billing account for the budget alert. Leave empty to skip the budget until it exists."
  type        = string
  default     = ""
}

variable "monthly_budget_inr" {
  description = "Monthly budget for alerts at 50/80/100%. Set by the founder; no default on purpose."
  type        = number
  default     = null
}

variable "placeholder_image" {
  description = "Image used when Terraform first creates a service; CI deploys real images afterwards."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "secret_ids" {
  description = "Secret Manager secrets the API, worker and web app read (values are added outside Terraform)."
  type        = list(string)
  default = [
    "DATABASE_URL",
    "DATABASE_URL_DIRECT",
    "SUPABASE_SERVICE_ROLE_KEY",
    "FIELD_ENCRYPTION_KEY",
    "HASH_PEPPER",
    "SEND_SMS_HOOK_SECRETS",
    "GOOGLE_PLACES_API_KEY",
    # Sign-in codes and safety texts (T16.1): Meta WhatsApp Cloud API token, Message Central password (Base64).
    "WHATSAPP_ACCESS_TOKEN",
    "MESSAGE_CENTRAL_KEY",
    # Service account key for checking Google Play purchases (T16.8); optional, Cloud Run's own account works too.
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    # AWS Rekognition (photo moderation, selfie liveness and face match; T16.3): an IAM user key pair for the API.
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    # 100ms live video tours (T16.4); VIDEO_PROVIDER=hms needs all four.
    "HMS_ACCESS_KEY",
    "HMS_APP_SECRET",
    "HMS_TEMPLATE_ID",
    "HMS_SUBDOMAIN",
    # Razorpay (T16.7): key id (public, sent to Checkout), key secret, and the webhook signing secret.
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    # Shared by the web app's server and the API: the API rate-limits web users by their own IP.
    "WEB_PROXY_SECRET",
    # Standard Webhooks secret(s) the DigiLocker provider signs its webhooks with (T3.1).
    "DIGILOCKER_WEBHOOK_SECRETS",
    # Message Central eKYCNow API key and Customer ID for DigiLocker verification (T16.2).
    "MESSAGE_CENTRAL_EKYC_API_KEY",
    "MESSAGE_CENTRAL_EKYC_CUSTOMER_ID",
    # Cloudflare R2 API token (S3 access key pair) for walkthrough videos (T3.6; docs/runbooks/r2-walkthroughs.md).
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    # Resend API key for work/college email links (T3.3, T16.6; docs/runbooks/email-resend.md).
    "RESEND_API_KEY",
    # Expo push access token, for the worker only (T5.7; push_access_token).
    "EXPO_ACCESS_TOKEN",
  ]
}

variable "supabase_url" {
  description = "Supabase project URL (https://<ref>.supabase.co) for the worker's Storage tasks (required: the worker refuses to start without it outside local)."
  type        = string
  default     = ""
}

variable "web_app_url" {
  description = "The web app's public origin (https://…), for links the worker sends (the safety share page, T5.6). Empty: the worker skips safety text retries."
  type        = string
  default     = ""
}

variable "texting_env" {
  description = "Who sends safety text retries from the worker (T16.1): SMS_PROVIDER and the non-secret WHATSAPP_* and MESSAGE_CENTRAL_* settings, the same values as the API's. The token and key come from Secret Manager and must have a value first. Empty: the worker skips the retries."
  type        = map(string)
  default     = {}

  validation {
    condition     = !contains(keys(var.texting_env), "WHATSAPP_ACCESS_TOKEN") && !contains(keys(var.texting_env), "MESSAGE_CENTRAL_KEY")
    error_message = "WHATSAPP_ACCESS_TOKEN and MESSAGE_CENTRAL_KEY are secrets: add them to Secret Manager, not here."
  }
}

variable "video_provider" {
  description = "Live video tours (T16.4): \"hms\" gives the worker the 100ms settings so it closes the rooms of tours that ran out of time (needs the four HMS_* secrets to have a value). Empty: the worker skips that sweep."
  type        = string
  default     = ""
}

variable "api_env" {
  description = "The API's plain settings (apps/api/src/env.ts): provider switches, URLs and ids. No secrets: those go in Secret Manager and are mounted with api_secrets. APP_ENV, TRUST_PROXY_HOPS and ROUTING_URL are set by the module."
  type        = map(string)
  default     = {}

  validation {
    condition     = length(setintersection(keys(var.api_env), ["APP_ENV", "TRUST_PROXY_HOPS", "ROUTING_URL", "PORT"])) == 0
    error_message = "APP_ENV, TRUST_PROXY_HOPS and ROUTING_URL are set by the module, and PORT by Cloud Run: remove them from api_env."
  }

  validation {
    condition = alltrue([
      for name in keys(var.api_env) :
      !contains(var.secret_ids, name) && !can(regex("(SECRETS?|KEY|TOKEN|PASSWORD|PEPPER)$", name))
    ])
    error_message = "api_env holds a secret's name: add its value to Secret Manager and its name to api_secrets, not here."
  }
}

variable "api_secrets" {
  description = "Secret Manager secrets the API mounts, each under its own name. Add a name only once the secret has a value: Cloud Run cannot start a revision that mounts a secret with no version."
  type        = set(string)
  default     = []

  validation {
    condition     = length(setsubtract(var.api_secrets, setsubtract(var.secret_ids, ["EXPO_ACCESS_TOKEN"]))) == 0
    error_message = "Every name in api_secrets must be in secret_ids, and not EXPO_ACCESS_TOKEN (only the worker reads it)."
  }
}

variable "web_env" {
  description = "The web app's plain settings (apps/web/lib/server/config.ts): API_URL, SUPABASE_URL, the public SUPABASE_ANON_KEY and so on. No secrets. APP_ENV and TRUST_PROXY_HOPS are set by the module."
  type        = map(string)
  default     = {}

  validation {
    condition     = length(setintersection(keys(var.web_env), ["APP_ENV", "TRUST_PROXY_HOPS", "PORT"])) == 0
    error_message = "APP_ENV and TRUST_PROXY_HOPS are set by the module, and PORT by Cloud Run: remove them from web_env."
  }

  # The two keys allowed here are public by design: the browser receives them.
  validation {
    condition = alltrue([
      for name in keys(var.web_env) :
      contains(["SUPABASE_ANON_KEY", "GOOGLE_MAPS_WEB_API_KEY"], name) ||
      (!contains(var.secret_ids, name) && !can(regex("(SECRETS?|KEY|TOKEN|PASSWORD|PEPPER)$", name)))
    ])
    error_message = "web_env holds a secret's name: WEB_PROXY_SECRET goes in Secret Manager and web_secrets; the web app gets no other secret."
  }
}

variable "web_secrets" {
  description = "Secret Manager secrets the web app mounts: only WEB_PROXY_SECRET, once it has a value (mount it on the API too)."
  type        = set(string)
  default     = []

  validation {
    condition     = length(setsubtract(var.web_secrets, setintersection(var.secret_ids, ["WEB_PROXY_SECRET"]))) == 0
    error_message = "web_secrets may hold only WEB_PROXY_SECRET (and it must be in secret_ids): the web app reads no other secret."
  }
}

variable "admin_env" {
  description = "The admin app's plain settings (apps/admin/lib/server/config.ts): API_URL, SUPABASE_URL and the public SUPABASE_ANON_KEY. No secrets. APP_ENV, TRUST_PROXY_HOPS and CF_ACCESS_* are set by the module."
  type        = map(string)
  default     = {}

  validation {
    condition     = length(setintersection(keys(var.admin_env), ["APP_ENV", "TRUST_PROXY_HOPS", "CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "PORT"])) == 0
    error_message = "APP_ENV, TRUST_PROXY_HOPS and CF_ACCESS_* are set by the module, and PORT by Cloud Run: remove them from admin_env."
  }

  # The key allowed here is public by design: the browser receives it.
  validation {
    condition = alltrue([
      for name in keys(var.admin_env) :
      name == "SUPABASE_ANON_KEY" ||
      (!contains(var.secret_ids, name) && !can(regex("(SECRETS?|KEY|TOKEN|PASSWORD|PEPPER)$", name)))
    ])
    error_message = "admin_env holds a secret's name: WEB_PROXY_SECRET goes in Secret Manager and admin_secrets; the admin app gets no other secret."
  }
}

variable "admin_secrets" {
  description = "Secret Manager secrets the admin app mounts: only WEB_PROXY_SECRET, once it has a value (mount it on the API too)."
  type        = set(string)
  default     = []

  validation {
    condition     = length(setsubtract(var.admin_secrets, setintersection(var.secret_ids, ["WEB_PROXY_SECRET"]))) == 0
    error_message = "admin_secrets may hold only WEB_PROXY_SECRET (and it must be in secret_ids): the admin app reads no other secret."
  }
}

variable "push_provider" {
  description = "Push notifications from the worker (T5.7): \"expo\" sends them through Expo Push. Empty: they are mocked and nobody receives any."
  type        = string
  default     = ""

  validation {
    condition     = contains(["", "expo"], var.push_provider)
    error_message = "push_provider must be empty or \"expo\"."
  }
}

variable "push_access_token" {
  description = "Give the worker EXPO_ACCESS_TOKEN from Secret Manager (it must have a value first). Needed when the Expo project enforces push security."
  type        = bool
  default     = false

  validation {
    condition     = !var.push_access_token || (var.push_provider == "expo" && contains(var.secret_ids, "EXPO_ACCESS_TOKEN"))
    error_message = "push_access_token needs push_provider = \"expo\" and EXPO_ACCESS_TOKEN in secret_ids."
  }
}

# --- Cloudflare Access for the admin app (T6.3; cloudflare.tf) ---------------------------------
variable "cloudflare_account_id" {
  description = "Cloudflare account id. Empty: no Access application yet, and the admin app refuses every request."
  type        = string
  default     = ""
}

variable "cloudflare_team_domain" {
  description = "Cloudflare Zero Trust team domain (<team>.cloudflareaccess.com), for the admin app to verify Access tokens."
  type        = string
  default     = ""
}

variable "admin_hostname" {
  description = "The admin app's hostname behind Cloudflare (admin.staging.<domain> or admin.<domain>; ADR-0007)."
  type        = string
  default     = ""
}

variable "admin_access_emails" {
  description = "Staff email addresses allowed through Cloudflare Access (their roles still come from private.staff_roles)."
  type        = list(string)
  default     = []
}

variable "admin_access_ip_ranges" {
  description = "Optional IP allow-list (CIDR ranges) for the admin app (FR-ADM-01). Empty: any network, with sign-in and a second factor."
  type        = list(string)
  default     = []
}

variable "admin_access_idp_id" {
  description = "The Zero Trust login method (identity provider) staff use for the admin app: one that reports MFA in amr (e.g. Okta or Microsoft Entra ID). See infra/terraform/README.md."
  type        = string
  default     = ""
}

# --- Monitoring (T6.9; monitoring.tf) -------------------------------------------------------------
variable "alert_email" {
  description = "Where alerts go (the founder's email). Empty: alerts open incidents in the console only."
  type        = string
  default     = ""
}

variable "alert_mobile_channel_ids" {
  description = "Notification channel ids of the Google Cloud mobile app (created by the app at sign-in, so not managed here): the urgent alerts push to them. See docs/runbooks/monitoring.md."
  type        = list(string)
  default     = []
}

variable "otp_sms_alert_per_10min" {
  description = "Alert when more OTP SMS than this are sent in 10 minutes (spec §7.6). 0: no alert until the founder sets a number."
  type        = number
  default     = 0
}
