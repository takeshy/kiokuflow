# Static global IP
resource "google_compute_global_address" "default" {
  name = "gemini-hub-ip"

  depends_on = [google_project_service.apis]
}

# Serverless NEG → Cloud Run
resource "google_compute_region_network_endpoint_group" "cloud_run" {
  name                  = "gemini-hub-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.app.name
  }

  depends_on = [google_project_service.apis]
}

# Backend service
resource "google_compute_backend_service" "default" {
  name                  = "gemini-hub-backend"
  protocol              = "HTTP"
  load_balancing_scheme = "EXTERNAL_MANAGED"

  backend {
    group = google_compute_region_network_endpoint_group.cloud_run.id
  }

  enable_cdn = true

  cdn_policy {
    cache_mode                   = "USE_ORIGIN_HEADERS"
    signed_url_cache_max_age_sec = 0
  }
}

data "google_storage_bucket_object_content" "storefront_domains" {
  count  = var.storefront_domain_registry_bucket == "" ? 0 : 1
  bucket = var.storefront_domain_registry_bucket
  name   = "routing/custom-domains.json"
}

locals {
  storefront_domains = var.storefront_domain_registry_bucket == "" ? [] : jsondecode(data.google_storage_bucket_object_content.storefront_domains[0].content).hosts
  shared_vm_hosts = merge({
    kakeratta = ["kakeratta.net", "www.kakeratta.net"]
    geo       = ["geo.mcp.takeshy.work"]
    }, var.shared_vm_hosts, length(local.storefront_domains) == 0 ? {} : {
    gemihub-web = distinct(concat(lookup(var.shared_vm_hosts, "gemihub-web", []), local.storefront_domains))
  })
}

# HTTPS URL map
# All Host headers fall through to the default service; SNI-based cert
# selection in the HTTPS proxy's certificate map handles per-domain certs.
resource "google_compute_url_map" "https" {
  name            = "gemini-hub-https"
  default_service = lookup(var.shared_vm_backends, "gemihub", google_compute_backend_service.default.id)
  lifecycle {
    precondition {
      condition = alltrue([for name in keys(var.shared_vm_backends) :
        name == "gemihub" || length(lookup(local.shared_vm_hosts, name, [])) > 0
      ])
      error_message = "Every additional shared VM backend needs explicit shared_vm_hosts."
    }
  }
  dynamic "host_rule" {
    for_each = { for k, v in var.shared_vm_backends : k => v if k != "gemihub" }
    content {
      hosts        = lookup(local.shared_vm_hosts, host_rule.key, [])
      path_matcher = "shared-${host_rule.key}"
    }
  }
  dynamic "path_matcher" {
    for_each = { for k, v in var.shared_vm_backends : k => v if k != "gemihub" }
    content {
      name            = "shared-${path_matcher.key}"
      default_service = path_matcher.value
    }
  }
}

# --- Certificate Manager (supports dynamic custom domain certs) ---

resource "google_certificate_manager_certificate_map" "default" {
  name = "gemihub-map"

  depends_on = [google_project_service.apis]
}

# --- Primary domain (gemihub.net) certificates ---

resource "google_certificate_manager_dns_authorization" "primary" {
  name   = "gemihub-net-dns-auth"
  domain = local.original_app_domain

  depends_on = [google_project_service.apis]
}

resource "google_certificate_manager_certificate" "primary_main" {
  name = "gemihub-net-main-cert"

  managed {
    domains            = [local.original_app_domain]
    dns_authorizations = [google_certificate_manager_dns_authorization.primary.id]
  }

  depends_on = [google_project_service.apis]
}

resource "google_certificate_manager_certificate_map_entry" "primary_main" {
  name         = "gemihub-net-main-entry"
  map          = google_certificate_manager_certificate_map.default.name
  hostname     = local.original_app_domain
  certificates = [google_certificate_manager_certificate.primary_main.id]
}

# Wildcard certificate for slug subdomains (*.gemihub.net).
# The DNS authorization for the apex covers the wildcard without needing a
# separate authorization record.
resource "google_certificate_manager_certificate" "primary_wildcard" {
  name = "gemihub-net-wildcard-cert"

  managed {
    domains            = ["*.${local.original_app_domain}"]
    dns_authorizations = [google_certificate_manager_dns_authorization.primary.id]
  }

  depends_on = [google_project_service.apis]
}

resource "google_certificate_manager_certificate_map_entry" "primary_wildcard" {
  name         = "gemihub-net-wildcard-entry"
  map          = google_certificate_manager_certificate_map.default.name
  hostname     = "*.${local.original_app_domain}"
  certificates = [google_certificate_manager_certificate.primary_wildcard.id]
}


# --- Load balancer front end ---
# Restored: the Business merge deleted the tail of this file to drop the
# retired gemihub.online certificates and took the front end with it, which a
# plan would have destroyed — that is the public entry point for gemihub.net.

# HTTPS proxy (uses Certificate Map for dynamic custom domain certs)
resource "google_compute_target_https_proxy" "default" {
  name            = "gemini-hub-https-proxy"
  url_map         = google_compute_url_map.https.id
  certificate_map = "//certificatemanager.googleapis.com/${google_certificate_manager_certificate_map.default.id}"
}

# HTTPS forwarding rule (port 443)
resource "google_compute_global_forwarding_rule" "https" {
  name                  = "gemini-hub-https-rule"
  target                = google_compute_target_https_proxy.default.id
  port_range            = "443"
  ip_address            = google_compute_global_address.default.id
  load_balancing_scheme = "EXTERNAL_MANAGED"
}

# --- HTTP → HTTPS redirect ---

resource "google_compute_url_map" "http_redirect" {
  name = "gemini-hub-http-redirect"

  default_url_redirect {
    https_redirect         = true
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
    strip_query            = false
  }

  depends_on = [google_project_service.apis]
}

resource "google_compute_target_http_proxy" "redirect" {
  name    = "gemini-hub-http-proxy"
  url_map = google_compute_url_map.http_redirect.id
}

resource "google_compute_global_forwarding_rule" "http" {
  name                  = "gemini-hub-http-rule"
  target                = google_compute_target_http_proxy.redirect.id
  port_range            = "80"
  ip_address            = google_compute_global_address.default.id
  load_balancing_scheme = "EXTERNAL_MANAGED"
}
