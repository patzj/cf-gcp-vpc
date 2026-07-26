resource "google_service_account" "cloudflared" {
  account_id = "${var.name_prefix}-cloudflared"

  depends_on = [google_project_service.apis]
}
