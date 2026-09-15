/*
resource "cloudflare_connectivity_directory_service" "postgres" {
  account_id   = var.cloudflare_account_id
  name         = "${var.name_prefix}-postgres-service"
  type         = "tcp"
  tcp_port     = 5432
  app_protocol = "postgresql"
  tls_settings = {
    cert_verification_mode = "disabled"
  }
  host = {
    ipv4 = google_sql_database_instance.postgres.private_ip_address
    network = {
      tunnel_id = cloudflare_zero_trust_tunnel_cloudflared.gcp.id
    }
  }
}
*/
