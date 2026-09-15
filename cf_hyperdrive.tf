/*
resource "cloudflare_hyperdrive_config" "postgres" {
  account_id = var.cloudflare_account_id
  name       = "${var.name_prefix}-postgres-hyperdrive"
  origin = {
    database   = google_sql_database.database.name
    password   = random_password.sql.result
    scheme     = "postgresql"
    user       = google_sql_user.user.name
    service_id = cloudflare_connectivity_directory_service.postgres.service_id
  }
  caching = {
    disabled = true
  }

  depends_on = [time_sleep.cloudflared_startup]
}
*/
