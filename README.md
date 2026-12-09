# Cloudflare Worker to GCP Private Services POC

## Overview

This POC shows that a Cloudflare Worker can reach private GCP services. Its
`/health` endpoint checks:

- Filestore over NFSv3, using [`enefes`](https://www.npmjs.com/package/enefes)
  ([technical design](https://app.notion.com/p/Technical-Design-Read-Only-NFS-Client-for-Cloudflare-Workers-3dbe2cb40bf381c2a8f5e281e335b120))
- Cloud SQL for PostgreSQL through Hyperdrive
- Memorystore for Redis

The connection paths are:

```text
NFS:        Worker → Workers VPC Network binding → Cloudflare Tunnel → Filestore private IP
PostgreSQL: Worker → Hyperdrive → Workers VPC service → Cloudflare Tunnel → Cloud SQL private IP
Redis:      Worker → Workers VPC Network binding → Cloudflare Tunnel → Memorystore private IP
```

`cloudflared` runs on a Compute Engine VM without an external IP and uses Cloud
NAT for outbound access to Cloudflare.

## NFS client

[`enefes`](https://www.npmjs.com/package/enefes) handles the portmapper lookup,
MOUNT, and NFSv3 `LOOKUP`/`READ` calls. `worker.ts` passes the Workers VPC
Network binding's `connect()` to it and maps the results to HTTP responses:

```typescript
import { authSys, connectNfs3 } from "enefes";

const nfs = await connectNfs3({
  host: env.FILESTORE_IP,
  connect: (address) => env.PRIVATE_NETWORK.connect(address),
  path: env.NFS_EXPORT_PATH,
  credential: authSys({ uid: 1000, gid: 1000 }),
});

const { handle, attributes } = await nfs.lookupPath("/reports/2026/q4/summary.txt");
return new Response(nfs.readStream(handle), {
  headers: { "content-length": String(attributes.size) },
});
```

The Worker has two routes:

- `/health` runs the `nfs`, `cloudSql`, and `redis` checks in `CHECKS` in
  parallel and reports each as `ok` or `failed`, returning 503 if any fails.
  Each check is the cheapest round trip: NFS reads the export's root
  attributes, Cloud SQL runs `SELECT 1`, and Redis sends `PING`. Failure
  details go to the Worker logs (`wrangler tail`).
- `/files/<path>` streams one seed file, or returns 502 with the error.

## Seed files

Everything under [`seed/`](seed) is copied into the Filestore share at the same
path:

```text
seed/
├── media/images/badge.svg
└── reports/2026/q4/
    ├── metrics.csv
    └── summary.txt
```

Terraform reads the tree with `fileset()`. The seed VM's startup script
([`templates/nfs-seed.sh.tftpl`](templates/nfs-seed.sh.tftpl)) writes each file
and checks its SHA-256. The Worker receives the list of paths as
`NFS_SEED_FILES` and serves only those. `terraform output seed_files` prints
each path's SHA-256.

To change the seed, add, edit, or remove files under `seed/` and run
`terraform apply`. The startup script changes, so Terraform replaces the seed
VM and the files are written again. Files removed from `seed/` stay in the
share until you delete them.

## Provisioned resources

- A 1 TiB Basic HDD Filestore instance using NFSv3
- The existing `cloudflared` `e2-micro` VM at `10.10.0.10`
- A dedicated `e2-micro` seed VM at `10.10.0.11`
- A `db-f1-micro` Cloud SQL for PostgreSQL 15 instance with a private IP
- A 1 GB Basic Memorystore for Redis 7.2 instance
- A Private Services Access peering range for Cloud SQL and Memorystore
- A Hyperdrive configuration and Workers VPC service for PostgreSQL
- A Cloudflare Worker with the Hyperdrive and VPC Network bindings

Filestore grants the tunnel VM read-only access. The seed VM receives
read-write access, copies the files under `seed/` into the share, and stops
itself. Its runtime is capped at ten minutes.

## Prerequisites

- Terraform 1.6 or newer
- Node.js and npm
- A billing-enabled GCP project with Filestore quota in the selected zone
- A GCP provisioning service-account key
- A Cloudflare account with Workers VPC access and a configured `workers.dev`
  subdomain

Enable Cloud Resource Manager before running Terraform:

```bash
gcloud services enable cloudresourcemanager.googleapis.com \
  --project=YOUR_GCP_PROJECT_ID
```

Grant the provisioning service account these project roles:

```text
roles/compute.instanceAdmin.v1
roles/compute.networkAdmin
roles/cloudsql.admin
roles/redis.admin
roles/file.editor
roles/serviceusage.serviceUsageAdmin
roles/iam.serviceAccountAdmin
roles/iam.serviceAccountUser
```

Create a Cloudflare API token with:

```text
Workers Scripts: Edit
Hyperdrive: Edit
Cloudflare Tunnel: Edit
Connectivity Directory: Admin
Connectivity Directory: Bind
```

## Configure

Create and secure the Terraform variables file:

```bash
cp terraform.tfvars.example terraform.tfvars
chmod 600 terraform.tfvars
```

Set the GCP project ID and service-account key, Cloudflare account ID and API
token, and the account's `workers.dev` subdomain. Enter only the subdomain
prefix, such as `example-account` for `example-account.workers.dev`.

## Build and deploy

```bash
npm ci
npm run build
terraform init
terraform validate
terraform apply
```

The apply waits two minutes after creating the seed VM so its startup script can
install the NFS client, copy the seed files, and stop. To inspect its startup
output when seeding fails:

```bash
gcloud compute instances get-serial-port-output \
  "$(terraform output -raw seed_vm_name)" \
  --zone="$(terraform output -raw gcp_zone)"
```

The successful log has one `NFS_SEED_FILE` line per file and ends with
`NFS_SEED_READY files=3`.

## Test

Check that the Worker can reach Filestore, Cloud SQL, and Memorystore:

```bash
curl --fail-with-body "$(terraform output -raw worker_url)/health"
```

```json
{ "status": "ok", "nfs": "ok", "cloudSql": "ok", "redis": "ok" }
```

Stream a seed file and compare its digest with the local copy:

```bash
curl --fail-with-body \
  "$(terraform output -raw worker_url)/files/reports/2026/q4/summary.txt" \
  | sha256sum
sha256sum seed/reports/2026/q4/summary.txt
```

## Destroy

```bash
terraform destroy
```

Basic HDD Filestore bills for the full 1 TiB provisioned capacity. Destroy the
POC promptly when testing is complete. The stopped seed VM retains its boot disk
until destroy.

## Limits and gotchas

- The Worker serves only seeded paths, under `/files/<path>`. Callers cannot
  choose a host, port, export, UID/GID, or NFS path.
- There is no timeout of its own; a stalled Filestore holds the request until
  Cloudflare's limits end it.
- NFSv3 traffic is plaintext. The private route and Filestore export rules are
  the connection controls for this POC.
- Cloudflare cannot select a privileged TCP source port. If Filestore rejects
  `MOUNT` or `READ` for that reason, the Worker returns the error
  and the design stops rather than adding a proxy.
- The portmapper (111), mount daemon (2050), and NFS (2049) must all be
  reachable through the tunnel.
- The PostgreSQL VPC service disables server-certificate verification. Cloud
  SQL uses a private certificate authority by default, and Workers VPC does not
  currently support uploading a custom CA certificate. TLS remains encrypted,
  but the server identity is not verified. See the
  [Workers VPC documentation](https://developers.cloudflare.com/hyperdrive/configuration/connect-to-private-database-vpc/#tls-certificate-verification).
- `terraform.tfvars`, Terraform state, and VM startup metadata contain
  credentials. Keep them private.
- Terraform leaves enabled GCP APIs in place after destroy.
- Service-producer cleanup can continue after a managed service is deleted.
  Google gives Cloud SQL as an example that can take up to four days. For that
  reason the Private Services Access connection uses
  `deletion_policy = "ABANDON"`: destroy drops it from state without deleting it
  through the API, and deleting the VPC network removes the peering. See the
  [Private Services Access documentation](https://cloud.google.com/vpc/docs/configure-private-services-access#delete-connection).
