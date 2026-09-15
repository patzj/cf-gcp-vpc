/*
resource "random_password" "sql" {
  length  = 24
  special = false
}

resource "google_sql_database_instance" "postgres" {
  name                = "${var.name_prefix}-postgres"
  database_version    = "POSTGRES_15"
  region              = var.gcp_region
  deletion_protection = false
  settings {
    tier              = "db-f1-micro"
    disk_size         = 10
    disk_type         = "PD_SSD"
    availability_type = "ZONAL"
    backup_configuration {
      enabled = false
    }
    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.vpc.id
    }
  }

  depends_on = [google_service_networking_connection.private]
}

resource "google_sql_database" "database" {
  name            = "app"
  instance        = google_sql_database_instance.postgres.name
  deletion_policy = "ABANDON"
}

resource "google_sql_user" "user" {
  name            = "health"
  instance        = google_sql_database_instance.postgres.name
  password        = random_password.sql.result
  deletion_policy = "ABANDON"
}
*/
