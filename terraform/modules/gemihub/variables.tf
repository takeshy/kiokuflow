variable "project_id" {
  description = "GCP project ID"
  type        = string
}

variable "project_number" {
  description = "GCP project number"
  type        = string
}

variable "region" {
  description = "GCP region for Cloud Run and Artifact Registry"
  type        = string
  default     = "asia-northeast1"
}

variable "domain" {
  description = "Custom domain for the application"
  type        = string
}


variable "google_site_verification_token" {
  description = "Google site verification token (without the 'google-site-verification=' prefix). Empty disables TXT record."
  type        = string
  default     = ""
}

variable "manage_dns" {
  description = "Whether to create a Cloud DNS zone and records for the domain"
  type        = bool
  default     = true
}

variable "manage_bigquery_views" {
  description = "Whether to create BigQuery views (requires log table to exist)"
  type        = bool
  default     = true
}

variable "cpu_idle" {
  description = "Whether to deallocate CPU when no requests are being processed"
  type        = bool
  default     = true
}

variable "root_folder_name" {
  description = "Google Drive root folder name for the application"
  type        = string
  default     = "kiokuflow"
}

variable "hubwork_review_slugs" {
  description = "Account slugs that bypass Stripe and receive a granted Pro account. Used for Google OAuth verification review."
  type        = list(string)
  default     = []
}

variable "hubwork_stripe_allowed_slugs" {
  description = "Account slugs allowed to proceed to Stripe checkout for new Pro subscriptions. Any other slug returns a 'currently unavailable' response."
  type        = list(string)
  default     = []
}

variable "manage_firestore_indexes" {
  description = "Whether to manage the Firestore indexes required by the organization features (requires an existing Firestore database)."
  type        = bool
  default     = false
}

variable "firestore_database_id" {
  description = "Firestore database the app uses (matches FIRESTORE_DATABASE_ID; \"(default)\" when unset)."
  type        = string
  default     = "(default)"
}

variable "super_admin_emails" {
  description = "Service administrators: access to /admin/enterprise and cross-organization operations. Empty disables the console entirely."
  type        = list(string)
  default     = []
}

variable "gcs_bucket_name" {
  description = "Bucket holding organization project files. Empty makes provisioning fall back to gemihub-{orgId}, which will not exist."
  type        = string
  default     = ""
}

variable "default_tenant_region" {
  description = "Region for organization tenants (Vertex AI location; GCS bucket lives wherever it was created)."
  type        = string
  default     = ""
}

variable "shared_vm_backends" {
  description = "Existing shared VM backends; empty keeps the Cloud Run deployment."
  type        = map(string)
  default     = {}
}

variable "shared_vm_hosts" {
  description = "Explicit hostnames for additional shared VM backends; existing Kakeratta/Geo defaults are retained."
  type        = map(list(string))
  default     = {}
  validation {
    condition = alltrue([for hosts in values(var.shared_vm_hosts) : length(hosts) > 0 &&
      alltrue([for host in hosts : can(regex("^(\\*\\.)?[a-z0-9][a-z0-9.-]*\\.[a-z]{2,}$", host))])
    ])
    error_message = "Each backend requires at least one DNS hostname."
  }
}

# A rename adds the new domain while retaining the original zone/certificates.
# Leave null for a fresh deployment; set explicitly for an existing service.
variable "legacy_app_domain" {
  description = "Original primary domain retained during the kiokuflow domain migration."
  type        = string
  default     = null
}

variable "rebrand_site_verification_token" {
  description = "Google Search Console verification token for the new domain, independently of the original domain token."
  type        = string
  default     = ""
}

variable "manage_rebrand_dns" {
  description = "Manage the new brand domain in Cloud DNS. False keeps its DNS at an external provider such as Cloudflare without changing the original domain's DNS resources."
  type        = bool
  default     = true
}

variable "storefront_domain_registry_bucket" {
  description = "Private bucket containing the booking service's automatically connected domain registry. Empty disables integration."
  type        = string
  default     = ""
}
