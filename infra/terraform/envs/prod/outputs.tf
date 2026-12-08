output "wif_provider" {
  description = "Value for the GCP_WIF_PROVIDER GitHub secret."
  value       = module.platform.wif_provider
}

output "deployer_service_account" {
  description = "Value for the GCP_DEPLOYER_SA GitHub secret."
  value       = module.platform.deployer_service_account
}

output "service_urls" {
  description = "Default run.app URLs (custom domains pending ADR-0007)."
  value       = module.platform.service_urls
}

output "admin_access_aud" {
  description = "The admin Access application's audience tag (the admin service's CF_ACCESS_AUD; set by Terraform)."
  value       = module.platform.admin_access_aud
}

output "operations_dashboard" {
  description = "The operations dashboard's id (Cloud Monitoring > Dashboards)."
  value       = module.platform.operations_dashboard
}
