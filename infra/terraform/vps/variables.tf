variable "host" {
  description = "Public IP address or host name of the VPS (Ubuntu 24.04 or 26.04, or Debian 12, reachable over SSH)."
  type        = string
}

variable "ssh_user" {
  description = "SSH user with sudo rights (root is fine)."
  type        = string
  default     = "root"
}

variable "ssh_private_key_path" {
  description = "Private key that the VPS accepts for ssh_user."
  type        = string
  default     = "~/.ssh/id_ed25519"
}

variable "repository_url" {
  description = "Git URL the VPS clones (must be readable from the server, e.g. a public HTTPS URL)."
  type        = string
}

variable "git_ref" {
  description = "Branch, tag or commit to deploy. Changing it redeploys."
  type        = string
  default     = "main"
}

variable "domain" {
  description = "Domain pointing at the VPS (A record). Set it to get HTTPS from Caddy and secure cookies; empty serves plain HTTP on the IP."
  type        = string
  default     = ""
}

variable "app_dir" {
  description = "Directory of the checkout on the VPS."
  type        = string
  default     = "/opt/heatmap"
}

variable "osrm_cities" {
  description = "Cities that get their own OSRM (car routing from OpenStreetMap). The data is prepared on the server once (infra/osrm/build.sh, several GB of RAM for waw); other cities use osrm_default_url."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for c in var.osrm_cities : contains(["waw", "vno"], c)])
    error_message = "osrm_cities may contain \"waw\" and \"vno\"."
  }
}

variable "osrm_default_url" {
  description = "OSRM for cities without their own (osrm_cities), including cities added by the admin; the public demo server by default (fair use: one request at a time, no SLA). Empty = such cities cannot compute maps until the admin sets a server."
  type        = string
  default     = "https://router.project-osrm.org"
}

variable "geocoder_url" {
  description = "Photon-compatible geocoder for address search (the public instance allows at most one request per second)."
  type        = string
  default     = "https://photon.komoot.io"
}

variable "monitoring" {
  description = "Start the optional monitoring (Compose profile `monitoring`: Prometheus now; Grafana, Loki, exporters and Alertmanager with plan B.7-B.9). false removes its containers and keeps their data. The application runs the same either way."
  type        = bool
  default     = false
}

variable "telegram_bot_token" {
  description = "Token of the Telegram bot that sends the alerts (from @BotFather). Empty: alerts are only visible in Alertmanager. Used with monitoring = true."
  type        = string
  default     = ""
  sensitive   = true
}

variable "telegram_chat_id" {
  description = "Chat the alerts go to: your user id, or a group id (negative). See specs/backend.md#monitoring."
  type        = string
  default     = ""
}

variable "deadman_url" {
  description = "Ping address of an external check (e.g. https://hc-ping.com/<uuid> of healthchecks.io) that the always-firing Watchdog alert calls every minute; when the pings stop, the check reports that the monitoring is down."
  type        = string
  default     = ""
  sensitive   = true
}

variable "deploy_public_key" {
  description = "Public half of the SSH key the CI pipeline deploys with (only for that; its private half is the GitHub secret DEPLOY_SSH_KEY). Empty: no deployments by CI."
  type        = string
  default     = ""

  validation {
    condition     = var.deploy_public_key == "" || can(regex("^ssh-ed25519 [A-Za-z0-9+/=]+( [^']*)?$", var.deploy_public_key))
    error_message = "deploy_public_key must be one ssh-ed25519 public key line."
  }
}


# ------------------------------------------------------------------ Hetzner Cloud (plan I.3)

variable "hcloud_token" {
  description = "Hetzner Cloud API token (project -> Security -> API tokens, read & write). Used for the Cloud Firewall of the server. Empty: no cloud resources are managed."
  type        = string
  default     = ""
  sensitive   = true
}

variable "hcloud_server_name" {
  description = "Name of the existing server in the Hetzner Cloud project (the one at `host`), to attach the firewall to."
  type        = string
  default     = ""
}

variable "object_storage_bucket" {
  description = "Hetzner Object Storage bucket for GTFS archives, timetable artifacts and database backups. Empty: everything stays on the server's disk."
  type        = string
  default     = ""
}

variable "object_storage_location" {
  description = "Location of the bucket (fsn1, nbg1, hel1); the endpoint is https://<location>.your-objectstorage.com."
  type        = string
  default     = "nbg1"
}

variable "object_storage_access_key" {
  description = "S3 access key of the bucket's project (Object Storage -> S3 credentials)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "object_storage_secret_key" {
  description = "S3 secret key belonging to object_storage_access_key."
  type        = string
  default     = ""
  sensitive   = true
}
