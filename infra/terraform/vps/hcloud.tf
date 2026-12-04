# Hetzner Cloud resources around the existing server (plan I.3). Only with hcloud_token set; the
# rest of this module works on any VPS without them.
#
# Cloud Firewall: filters traffic before it reaches the server (in front of ufw on the server, and
# unlike ufw not bypassed by ports Docker publishes). In: SSH, HTTP, HTTPS and ping; out: anything.

provider "hcloud" {
  token = var.hcloud_token
}

locals {
  hcloud = var.hcloud_token != "" && var.hcloud_server_name != ""
}

data "hcloud_server" "app" {
  count = local.hcloud ? 1 : 0
  name  = var.hcloud_server_name
}

resource "hcloud_firewall" "app" {
  count = local.hcloud ? 1 : 0
  name  = "dasiah-app"
  labels = {
    app        = "dasiah"
    managed_by = "terraform"
  }

  dynamic "rule" {
    for_each = {
      ssh   = "22"
      http  = "80"
      https = "443"
    }
    content {
      description = rule.key
      direction   = "in"
      protocol    = "tcp"
      port        = rule.value
      source_ips  = ["0.0.0.0/0", "::/0"]
    }
  }

  rule {
    description = "ping"
    direction   = "in"
    protocol    = "icmp"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
}

resource "hcloud_firewall_attachment" "app" {
  count       = local.hcloud ? 1 : 0
  firewall_id = hcloud_firewall.app[0].id
  server_ids  = [data.hcloud_server.app[0].id]
}
