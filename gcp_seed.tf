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

  metadata_startup_script = templatefile("${path.module}/templates/nfs-seed.sh.tftpl", {
    filestore_ip = google_filestore_instance.nfs.networks[0].ip_addresses[0]
    share        = "/${google_filestore_instance.nfs.file_shares[0].name}"
    files        = local.nfs_seed_files
  })

  depends_on = [google_compute_router_nat.nat]
}

resource "time_sleep" "nfs_seed" {
  depends_on      = [google_compute_instance.nfs_seed]
  create_duration = "120s"
  triggers = {
    seed_vm_id = google_compute_instance.nfs_seed.id
  }
}
