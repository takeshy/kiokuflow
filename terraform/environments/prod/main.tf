terraform {
  required_version = ">= 1.5"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# --------------- Variables (pass-through) ---------------

variable "project_id" {
  description = "GCP project ID"
  type        = string
}

variable "project_number" {
  description = "GCP project number"
  type        = string
}

variable "region" {
  description = "GCP region"
  type        = string
  default     = "asia-northeast1"
}

variable "domain" {
  description = "Custom domain for the application"
  type        = string
}

variable "google_site_verification_token" {
  description = "Google site verification token"
  type        = string
  default     = ""
}

variable "hubwork_review_slugs" {
  description = "Account slugs that bypass Stripe and receive a granted Pro account."
  type        = list(string)
  default     = []
}

variable "super_admin_emails" {
  description = "Service administrators (comma-joined into SUPER_ADMIN_EMAILS)."
  type        = list(string)
  default     = []
}

variable "gcs_bucket_name" {
  description = "Bucket holding organization project files."
  type        = string
  default     = ""
}

variable "default_tenant_region" {
  description = "Region for organization tenants."
  type        = string
  default     = ""
}

variable "manage_firestore_indexes" {
  description = "Whether to manage the Firestore indexes required by the organization features."
  type        = bool
  default     = false
}

variable "firestore_database_id" {
  description = "Firestore database the app uses (matches FIRESTORE_DATABASE_ID)."
  type        = string
  default     = "(default)"
}

# --------------- Module ---------------

module "gemihub" {
  source                            = "../../modules/gemihub"
  shared_vm_backends                = var.shared_vm_backends
  shared_vm_hosts                   = var.shared_vm_hosts
  storefront_domain_registry_bucket = var.storefront_domain_registry_bucket

  project_id                      = var.project_id
  project_number                  = var.project_number
  region                          = var.region
  domain                          = var.domain
  legacy_app_domain               = var.legacy_app_domain
  manage_rebrand_dns              = var.manage_rebrand_dns
  rebrand_site_verification_token = var.rebrand_site_verification_token
  google_site_verification_token  = var.google_site_verification_token
  cpu_idle                        = false
  hubwork_review_slugs            = var.hubwork_review_slugs
  hubwork_stripe_allowed_slugs    = ["takeshy"]
  manage_firestore_indexes        = var.manage_firestore_indexes
  firestore_database_id           = var.firestore_database_id
  super_admin_emails              = var.super_admin_emails
  gcs_bucket_name                 = var.gcs_bucket_name
  default_tenant_region           = var.default_tenant_region
}

# --------------- Outputs ---------------

output "load_balancer_ip" {
  description = "Global static IP address for DNS A record"
  value       = module.gemihub.load_balancer_ip
}

output "cloud_run_url" {
  description = "Cloud Run service URL"
  value       = module.gemihub.cloud_run_url
}

output "gemihub_okf_bucket" {
  description = "Private Cloud Storage bucket for managed kiokuflow OKF releases"
  value       = module.gemihub.gemihub_okf_bucket
}

output "tenant_data_bucket" {
  description = "Private Cloud Storage bucket for organization project data"
  value       = module.gemihub.tenant_data_bucket
}

output "nameservers" {
  description = "Cloud DNS nameservers, or empty for Cloudflare-managed new-domain DNS."
  value       = module.gemihub.nameservers
}

variable "shared_vm_backends" {
  description = "Existing shared VM backends; empty keeps the Cloud Run deployment."
  type        = map(string)
  default     = {}
}

variable "shared_vm_hosts" {
  description = "Additional shared VM hostname routes."
  type        = map(list(string))
  default     = {}
}

variable "legacy_app_domain" {
  description = "Original primary domain to retain during migration."
  type        = string
  default     = null
}

variable "rebrand_site_verification_token" {
  description = "Google site verification token for kiokuflow.net."
  type        = string
  default     = ""
}

output "legacy_nameservers" {
  description = "Nameservers of the retained original domain."
  value       = module.gemihub.legacy_nameservers
}

variable "manage_rebrand_dns" {
  description = "Manage new-domain Cloud DNS records; false for Cloudflare Registrar. Existing legacy DNS stays managed."
  type        = bool
  default     = true
}

output "rebrand_dns_authorization" {
  description = "CNAME to add in Cloudflare DNS with proxy disabled for Google-managed certificate issuance/renewal."
  value       = module.gemihub.rebrand_dns_authorization
}

variable "storefront_domain_registry_bucket" {
  description = "Booking service domain registry bucket."
  type        = string
  default     = ""
}
