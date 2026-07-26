output "worker_url" {
  value = "https://${cloudflare_worker.health.name}.${var.cloudflare_workers_subdomain}.workers.dev"
}
