resource "google_compute_instance" "nfs_seed" {
  name         = "${var.name_prefix}-nfs-seed"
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
    network_ip = local.nfs_seed_ip
  }

  service_account {
    email  = google_service_account.cloudflared.email
    scopes = []
  }

  scheduling {
    automatic_restart           = false
    instance_termination_action = "STOP"

    max_run_duration {
      seconds = 600
    }
  }

  metadata_startup_script = <<-SCRIPT
    #!/bin/bash
    set -euo pipefail

    mount_point="/mnt/filestore"
    apt-get update
    apt-get install -y nfs-common
    mkdir -p "$mount_point"
    mount -o rw,vers=3,proto=tcp \
      "${google_filestore_instance.nfs.networks[0].ip_addresses[0]}:/share" \
      "$mount_point"
    trap 'umount "$mount_point" || true' EXIT

    install -d -m 0755 "$mount_point/reports"
    echo "${local.nfs_seed_content_b64}" | base64 --decode \
      > "$mount_point/reports/hello.txt"
    chmod 0644 "$mount_point/reports/hello.txt"

    actual_sha256="$(sha256sum "$mount_point/reports/hello.txt" | cut -d ' ' -f 1)"
    test "$actual_sha256" = "${local.nfs_seed_sha256}"
    logger -t nfs-seed \
      "NFS_SEED_READY path=/reports/hello.txt sha256=$actual_sha256"

    sync
    umount "$mount_point"
    trap - EXIT
    shutdown -h now
  SCRIPT

  depends_on = [google_compute_router_nat.nat]
}

resource "time_sleep" "nfs_seed" {
  depends_on      = [google_compute_instance.nfs_seed]
  create_duration = "120s"
  triggers = {
    seed_vm_id = google_compute_instance.nfs_seed.id
  }
}
