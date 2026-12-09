locals {
  cloudflared_ip = "10.10.0.10"
  nfs_seed_ip    = "10.10.0.11"
  nfs_seed_dir   = "${path.module}/seed"

  # Every file under seed/, keyed by its absolute path inside the share.
  nfs_seed_files = {
    for f in fileset(local.nfs_seed_dir, "**") : "/${f}" => {
      b64    = filebase64("${local.nfs_seed_dir}/${f}")
      sha256 = filesha256("${local.nfs_seed_dir}/${f}")
    }
  }
}

resource "google_filestore_instance" "nfs" {
  name     = "${var.name_prefix}-nfs"
  location = var.gcp_zone
  tier     = "BASIC_HDD"
  protocol = "NFS_V3"

  file_shares {
    name        = "share"
    capacity_gb = 1024

    nfs_export_options {
      ip_ranges   = ["${local.nfs_seed_ip}/32"]
      access_mode = "READ_WRITE"
      squash_mode = "NO_ROOT_SQUASH"
    }

    nfs_export_options {
      ip_ranges   = ["${local.cloudflared_ip}/32"]
      access_mode = "READ_ONLY"
      squash_mode = "ROOT_SQUASH"
      anon_uid    = 1000
      anon_gid    = 1000
    }
  }

  networks {
    network      = google_compute_network.vpc.name
    modes        = ["MODE_IPV4"]
    connect_mode = "DIRECT_PEERING"
  }

  deletion_protection_enabled = false

  depends_on = [google_project_service.apis]
}
