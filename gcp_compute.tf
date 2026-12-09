resource "google_compute_instance" "cloudflared" {
  name         = "${var.name_prefix}-cloudflared"
  machine_type = "e2-micro"
  zone         = var.gcp_zone
  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 10
    }
  }
  network_interface {
    subnetwork = google_compute_subnetwork.subnet.id
    network_ip = local.cloudflared_ip
  }
  service_account {
    email  = google_service_account.cloudflared.email
    scopes = []
  }
  metadata_startup_script = <<-SCRIPT
    #!/bin/bash
    set -euo pipefail
    apt-get update
    apt-get install -y curl
    curl -fsSL \
      "https://github.com/cloudflare/cloudflared/releases/download/2026.5.2/cloudflared-linux-amd64" \
      -o /usr/local/bin/cloudflared
    chmod 0755 /usr/local/bin/cloudflared
    cloudflared service install \
      "${data.cloudflare_zero_trust_tunnel_cloudflared_token.gcp.token}"
    systemctl enable --now cloudflared
  SCRIPT
}

resource "time_sleep" "cloudflared_startup" {
  depends_on      = [google_compute_instance.cloudflared]
  create_duration = "90s"
}
