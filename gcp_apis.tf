resource "google_project_service" "apis" {
  for_each = toset([
    "compute.googleapis.com",
    "file.googleapis.com",
    "iam.googleapis.com",
    # "redis.googleapis.com",
    # "servicenetworking.googleapis.com",
    # "sqladmin.googleapis.com",
  ])

  service            = each.value
  disable_on_destroy = false
}
