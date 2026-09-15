output "worker_url" {
  value = "https://${cloudflare_worker.health.name}.${var.cloudflare_workers_subdomain}.workers.dev"
}

output "filestore_ip" {
  value = google_filestore_instance.nfs.networks[0].ip_addresses[0]
}

output "filestore_share" {
  value = "/share"
}

output "seed_vm_name" {
  value = google_compute_instance.nfs_seed.name
}

output "gcp_zone" {
  value = var.gcp_zone
}

output "seed_file_sha256" {
  value = local.nfs_seed_sha256
}

output "seed_file_path" {
  value = "/reports/hello.txt"
}
