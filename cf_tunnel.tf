resource "cloudflare_zero_trust_tunnel_cloudflared" "gcp" {
  account_id = var.cloudflare_account_id
  name       = "${var.name_prefix}-tunnel"
  config_src = "cloudflare"
}

data "cloudflare_zero_trust_tunnel_cloudflared_token" "gcp" {
  account_id = var.cloudflare_account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.gcp.id
}
