# GCP production (docs/03 §4.2, §10.3; T6.8): the same platform module as staging, with
# deletion protection, deploys only from release tags after approval (WIF), and production names.
# BLOCKED: needs the founder's production GCP project, billing, Supabase project and domain.
module "platform" {
  source = "../../modules/platform"

  environment         = "production"
  deletion_protection = true

  project_id               = var.project_id
  api_min_instances        = var.api_min_instances
  region                   = var.region
  github_repository        = var.github_repository
  billing_account_id       = var.billing_account_id
  monthly_budget_inr       = var.monthly_budget_inr
  placeholder_image        = var.placeholder_image
  secret_ids               = var.secret_ids
  supabase_url             = var.supabase_url
  web_app_url              = var.web_app_url
  texting_env              = var.texting_env
  video_provider           = var.video_provider
  api_env                  = var.api_env
  api_secrets              = var.api_secrets
  web_env                  = var.web_env
  web_secrets              = var.web_secrets
  admin_env                = var.admin_env
  admin_secrets            = var.admin_secrets
  push_provider            = var.push_provider
  push_access_token        = var.push_access_token
  cloudflare_account_id    = var.cloudflare_account_id
  cloudflare_team_domain   = var.cloudflare_team_domain
  admin_hostname           = var.admin_hostname
  admin_access_emails      = var.admin_access_emails
  admin_access_ip_ranges   = var.admin_access_ip_ranges
  admin_access_idp_id      = var.admin_access_idp_id
  alert_email              = var.alert_email
  alert_mobile_channel_ids = var.alert_mobile_channel_ids
  otp_sms_alert_per_10min  = var.otp_sms_alert_per_10min
}
