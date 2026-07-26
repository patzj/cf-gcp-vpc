provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

provider "google" {
  credentials = var.gcp_credentials
  project     = var.gcp_project_id
  region      = var.gcp_region
  zone        = var.gcp_zone
}
