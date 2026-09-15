resource "cloudflare_worker" "health" {
  account_id = var.cloudflare_account_id
  name       = "${var.name_prefix}-worker"
  subdomain = {
    enabled          = true
    previews_enabled = false
  }
}

resource "cloudflare_worker_version" "health" {
  account_id         = var.cloudflare_account_id
  worker_id          = cloudflare_worker.health.id
  compatibility_date = "2026-01-01"
  compatibility_flags = [
    "nodejs_compat",
  ]
  main_module = "worker.js"
  modules = [{
    name         = "worker.js"
    content_file = "${path.module}/dist/worker.js"
    content_type = "application/javascript+module"
  }]
  bindings = [
    /*
    {
      name = "HYPERDRIVE"
      type = "hyperdrive"
      id   = cloudflare_hyperdrive_config.postgres.id
    },
    */
    {
      name      = "PRIVATE_NETWORK"
      type      = "vpc_network"
      tunnel_id = cloudflare_zero_trust_tunnel_cloudflared.gcp.id
    },
    /*
    {
      name = "REDIS_HOST"
      type = "plain_text"
      text = google_redis_instance.cache.host
    },
    */
    {
      name = "FILESTORE_IP"
      type = "plain_text"
      text = google_filestore_instance.nfs.networks[0].ip_addresses[0]
    },
    {
      name = "NFS_EXPORT_PATH"
      type = "plain_text"
      text = "/share"
    },
    {
      name = "NFS_EXPECTED_SHA256"
      type = "plain_text"
      text = local.nfs_seed_sha256
    },
  ]

  depends_on = [
    time_sleep.cloudflared_startup,
    time_sleep.nfs_seed,
  ]
}

resource "cloudflare_workers_deployment" "health" {
  account_id  = var.cloudflare_account_id
  script_name = cloudflare_worker.health.name
  strategy    = "percentage"
  versions = [{
    version_id = cloudflare_worker_version.health.id
    percentage = 100
  }]
}
