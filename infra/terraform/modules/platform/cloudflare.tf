# --- Cloudflare Access in front of the admin app (FR-ADM-01; docs/03 §14; T6.3) -----------------
# Staff reach admin.<domain> only after signing in at Cloudflare Access with the organisation's
# identity provider (only that one: allowed_idps) and a second factor, optionally from listed IP
# ranges. Access then adds a signed token to each request, which the admin app verifies
# (apps/admin/lib/server/access.ts).
#
# The second factor is checked from the identity provider's `amr` claim, so the provider must be
# one that reports it (e.g. Okta or Microsoft Entra ID with MFA). Cloudflare's one-time email PIN
# and plain Google sign-in do not: with those every staff member would be refused (README).
#
# Created only once cloudflare_account_id and admin_hostname are set: the account and the domain
# wait on the founder (ADR-0007, custom domains). Until then the admin service refuses every
# request (no audience tag to check).

locals {
  access_enabled   = var.cloudflare_account_id != "" && var.admin_hostname != ""
  admin_access_aud = local.access_enabled ? cloudflare_zero_trust_access_application.admin[0].aud : ""
}

# Optional office/VPN IP allow-list (FR-ADM-01): any one of these ranges.
resource "cloudflare_zero_trust_list" "admin_ips" {
  count       = local.access_enabled && length(var.admin_access_ip_ranges) > 0 ? 1 : 0
  account_id  = var.cloudflare_account_id
  name        = "Flatrimony admin IP ranges (${var.environment})"
  type        = "IP"
  description = "Where staff may reach the admin app from (FR-ADM-01)."
  items       = [for r in var.admin_access_ip_ranges : { value = r }]
}

resource "cloudflare_zero_trust_access_policy" "admin_staff" {
  count            = local.access_enabled ? 1 : 0
  account_id       = var.cloudflare_account_id
  name             = "Flatrimony staff (${var.environment})"
  decision         = "allow"
  session_duration = "12h"
  # Who: the listed staff email addresses (their app roles still come from private.staff_roles).
  include = [for e in var.admin_access_emails : { email = { email = e } }]
  # And: a second factor at the identity provider (its amr says mfa), and the IP allow-list when
  # there is one.
  require = concat(
    [{ auth_method = { auth_method = "mfa" } }],
    length(var.admin_access_ip_ranges) > 0 ? [{ ip_list = { id = cloudflare_zero_trust_list.admin_ips[0].id } }] : [],
  )
}

resource "cloudflare_zero_trust_access_application" "admin" {
  count                = local.access_enabled ? 1 : 0
  account_id           = var.cloudflare_account_id
  name                 = "Flatrimony admin (${var.environment})"
  domain               = var.admin_hostname
  type                 = "self_hosted"
  app_launcher_visible = false
  # Only the organisation's identity provider (the session length is the policy's: 12 hours).
  allowed_idps = [var.admin_access_idp_id]
  policies     = [{ id = cloudflare_zero_trust_access_policy.admin_staff[0].id, precedence = 1 }]

  lifecycle {
    precondition {
      condition     = length(var.admin_access_emails) > 0
      error_message = "admin_access_emails is empty: nobody could reach the admin app."
    }
    precondition {
      condition     = var.cloudflare_team_domain != ""
      error_message = "cloudflare_team_domain is needed for the admin app to verify Access tokens."
    }
    precondition {
      condition     = var.admin_access_idp_id != ""
      error_message = "admin_access_idp_id is needed: an identity provider that reports MFA (see the README)."
    }
  }
}
