terraform {
  required_version = ">= 1.9"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
    # Cloudflare Access in front of the admin app (T6.3; modules/platform/cloudflare.tf).
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }

  # Remote state in a versioned GCS bucket (docs/03 §10.6). The bucket name is passed at init:
  #   terraform init -backend-config="bucket=<state-bucket>" -backend-config="prefix=staging"
  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# The API token comes from the CLOUDFLARE_API_TOKEN environment variable (never in a file); it
# needs Access: Apps and Policies Edit, and Zero Trust Lists Edit, on the account.
provider "cloudflare" {}
