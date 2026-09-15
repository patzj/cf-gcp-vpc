# Cloudflare Worker to GCP Filestore POC

## Overview

This POC reads a fixed file from a private GCP Filestore instance directly from
a Cloudflare Worker. The Worker implements the small read-only NFSv3 surface
described in the [technical design](https://app.notion.com/p/Technical-Design-Read-Only-NFS-Client-for-Cloudflare-Workers-3dbe2cb40bf381c2a8f5e281e335b120).

The connection path is:

```text
Worker → Workers VPC Network binding → Cloudflare Tunnel → GCP VPC → Filestore
```

Cloud SQL and Memorystore resources from the original connectivity example are
preserved as commented Terraform and Worker code.

## NFS client library

The [NFS client package](packages/nfs-client/README.md) owns connection setup,
NFSv3 decoding, bounded reads, deadlines, cancellation, and operation metrics.
`worker.ts` configures the library and maps its results to HTTP responses.

```typescript
import { NfsFileSystem } from "@cf-gcp-vpc/nfs-client";
import { WorkersVpcTransport } from "@cf-gcp-vpc/nfs-client/workers";

const nfs = new NfsFileSystem({
  transport: new WorkersVpcTransport(env.PRIVATE_NETWORK),
  server: env.FILESTORE_IP,
  exportPath: env.NFS_EXPORT_PATH,
  uid: 1000,
  gid: 1000,
});

const contents = await nfs.readFile("/reports/hello.txt"); // Uint8Array
const stream = await nfs.readStream("/reports/hello.txt"); // ReadableStream
return new Response(stream);
```

Each call uses its own connection. Buffered reads close automatically;
streaming reads close at EOF, on failure, or when the consumer cancels the stream.

## Provisioned resources

- A 1 TiB Basic HDD Filestore instance using NFSv3
- The existing `cloudflared` `e2-micro` VM at `10.10.0.10`
- A dedicated `e2-micro` seed VM at `10.10.0.11`
- A Cloudflare Worker with the existing VPC Network binding

Filestore grants the tunnel VM read-only access. The seed VM receives
read-write access, creates `/reports/hello.txt`, and stops itself. Its runtime
is capped at ten minutes.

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
roles/file.editor
roles/serviceusage.serviceUsageAdmin
roles/iam.serviceAccountAdmin
roles/iam.serviceAccountUser
```

Create a Cloudflare API token with:

```text
Workers Scripts: Edit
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
npm test
npm run build
terraform init
terraform validate
terraform apply
```

The apply waits two minutes after creating the seed VM so its startup script can
install the NFS client, create the fixture, and stop. To inspect its startup
output when seeding fails:

```bash
gcloud compute instances get-serial-port-output \
  "$(terraform output -raw seed_vm_name)" \
  --zone="$(terraform output -raw gcp_zone)"
```

The successful log contains `NFS_SEED_READY`.

## Test

Check that a fresh Worker invocation reads and verifies the file:

```bash
curl --fail-with-body "$(terraform output -raw worker_url)/health"
```

Expected response:

```json
{
  "status": "ok",
  "nfs": "ok",
  "path": "/reports/hello.txt",
  "bytes": 25,
  "sha256": "f9c63ae1bc003b0fd601e6e22ec2f71ff904287bdea2de3bcfe298a9e3c00dfc"
}
```

Stream the file and verify it independently:

```bash
curl --fail-with-body \
  "$(terraform output -raw worker_url)/files/reports/hello.txt" \
  | sha256sum
```

Expected digest:

```text
f9c63ae1bc003b0fd601e6e22ec2f71ff904287bdea2de3bcfe298a9e3c00dfc
```

## Destroy

```bash
terraform destroy
```

Basic HDD Filestore bills for the full 1 TiB provisioned capacity. Destroy the
POC promptly when testing is complete. The stopped seed VM retains its boot disk
until destroy.

## Limits and gotchas

- The Worker reads only `/reports/hello.txt`; callers cannot choose a host,
  port, export, UID/GID, or NFS path.
- Reads use 64 KiB chunks and are capped at 1 MiB and ten seconds.
- NFSv3 traffic is plaintext. The private route and Filestore export rules are
  the connection controls for this POC.
- Cloudflare cannot select a privileged TCP source port. If Filestore rejects
  `MOUNT` or `READ` for that reason, the Worker returns the failed protocol stage
  and the design stops rather than adding a proxy.
- Terraform leaves enabled GCP APIs in place after destroy.
