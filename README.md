# Cloudflare to GCP Private Connectivity POC

## Overview

This POC demonstrates that web services can run on Cloudflare while continuing
to use services hosted in GCP. It establishes the private connectivity backbone
and uses a Cloudflare Worker health endpoint to verify access to:

- Cloud SQL for PostgreSQL through Hyperdrive and a Workers VPC service
- Memorystore for Redis through a Workers VPC Network binding

## Connection flow

- PostgreSQL: Worker → Hyperdrive → Workers VPC service → Cloudflare Tunnel →
  Cloud SQL private IP
- Redis: Worker → Workers VPC Network binding → Cloudflare Tunnel →
  Memorystore private IP
- Tunnel: `cloudflared` runs on a Compute Engine VM without an external IP and
  uses Cloud NAT for outbound access to Cloudflare

## Upcoming

- Test the same private GCP connectivity from Cloudflare Containers.
- Decide whether the container deployment belongs in Terraform or separate
  project tooling.

## Prerequisites

- Terraform 1.6 or newer
- Node.js and npm
- A billing-enabled GCP project
- A GCP provisioning service-account key
- A Cloudflare account with Workers VPC access and a configured `workers.dev`
  subdomain

## GCP setup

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
roles/serviceusage.serviceUsageAdmin
roles/iam.serviceAccountAdmin
roles/iam.serviceAccountUser
```

## Cloudflare setup

Create a Cloudflare API token under **My Profile > API Tokens** with:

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

## Deploy

```bash
npm ci
npm run build
terraform init
terraform validate
terraform apply
```

## Test

```bash
curl --fail-with-body "$(terraform output -raw worker_url)/health"
```

Expected response:

```json
{"status":"ok","cloudSql":"ok","redis":"ok"}
```

## Destroy

```bash
terraform destroy
```

## Gotchas

The defaults prioritize a working POC and are not a secure deployment baseline.

- The PostgreSQL VPC service disables server-certificate verification. Cloud
  SQL uses a private certificate authority by default, and Workers VPC does not
  currently support uploading a custom CA certificate. TLS remains encrypted,
  but the server identity is not verified. See the
  [Workers VPC documentation](https://developers.cloudflare.com/hyperdrive/configuration/connect-to-private-database-vpc/#tls-certificate-verification).
- `terraform.tfvars`, Terraform state, and VM startup metadata contain
  credentials. Keep them private.
- Terraform leaves enabled GCP APIs in place after destroy.
- Service-producer cleanup can continue after a managed service is deleted.
  Google gives Cloud SQL as an example that can take up to four days. The
  connection deletion error does not identify which producer is still using
  it. If this occurs, wait and rerun `terraform destroy`. See the
  [Private Services Access documentation](https://cloud.google.com/vpc/docs/configure-private-services-access#delete-connection).
