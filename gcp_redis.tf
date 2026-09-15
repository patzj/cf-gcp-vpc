/*
resource "google_redis_instance" "cache" {
  name                = "${var.name_prefix}-redis"
  tier                = "BASIC"
  memory_size_gb      = 1
  region              = var.gcp_region
  authorized_network  = google_compute_network.vpc.id
  connect_mode        = "PRIVATE_SERVICE_ACCESS"
  redis_version       = "REDIS_7_2"
  deletion_protection = false

  depends_on = [google_service_networking_connection.private]
}
*/
