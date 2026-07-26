variable "cloudflare_account_id" {
  type = string
}

variable "cloudflare_api_token" {
  type      = string
  sensitive = true
}

variable "cloudflare_workers_subdomain" {
  type = string
}

variable "name_prefix" {
  type    = string
  default = "cf-gcp-private"
}

variable "gcp_project_id" {
  type = string
}

variable "gcp_credentials" {
  type      = string
  sensitive = true
}

variable "gcp_region" {
  type    = string
  default = "us-central1"
}

variable "gcp_zone" {
  type    = string
  default = "us-central1-a"
}
