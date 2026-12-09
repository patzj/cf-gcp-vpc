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

output "seed_files" {
  description = "SHA-256 of each seeded file, keyed by its path in the share."
  value       = { for path, f in local.nfs_seed_files : path => f.sha256 }
}
