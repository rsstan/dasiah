# Deploys the Compose profile `full` to an existing VPS over SSH: installs Docker from the
# distribution's packages, checks out the repository into <app_dir>/src, writes the env file with secrets generated
# here, builds the images on the server and starts the stack. Provider-agnostic: any VPS with
# Ubuntu/Debian and SSH works.
#
# The generated secrets live in the Terraform state (terraform.tfstate, git-ignored): keep the
# state private, it is the only copy besides the env file on the server.

locals {
  db_roles = ["postgres", "app_admin", "svc_identity", "svc_transit", "svc_accessibility", "svc_places", "reporting"]
  site     = var.domain == "" ? ":80" : var.domain
  origin   = var.domain == "" ? "http://${var.host}" : "https://${var.domain}"
  bucket   = var.object_storage_bucket != "" && var.object_storage_access_key != ""
  # Grafana on its own name, only with a domain (it needs a certificate and an A record).
  grafana = var.monitoring && var.domain != "" ? "grafana.${var.domain}" : ""

  env_file = join("\n", [
    "# Written by infra/terraform/vps; do not edit on the server (the next apply replaces it).",
    "POSTGRES_DB=heatmap",
    "POSTGRES_USER=postgres",
    "POSTGRES_PASSWORD=${random_password.db["postgres"].result}",
    "DB_PASSWORD_APP_ADMIN=${random_password.db["app_admin"].result}",
    "DB_PASSWORD_SVC_IDENTITY=${random_password.db["svc_identity"].result}",
    "DB_PASSWORD_SVC_TRANSIT=${random_password.db["svc_transit"].result}",
    "DB_PASSWORD_SVC_ACCESSIBILITY=${random_password.db["svc_accessibility"].result}",
    "DB_PASSWORD_SVC_PLACES=${random_password.db["svc_places"].result}",
    "DB_PASSWORD_REPORTING=${random_password.db["reporting"].result}",
    "RABBITMQ_USER=heatmap",
    "RABBITMQ_PASSWORD=${random_password.rabbitmq.result}",
    "SEED_DEMO_PASSWORD=${random_password.demo.result}",
    # Ed25519 key for signing access tokens, one line with \n escapes as identity expects.
    "JWT_PRIVATE_KEY=${replace(trimspace(tls_private_key.jwt.private_key_pem), "\n", "\\n")}",
    "JWT_KEY_ID=vps-1",
    "SITE_ADDRESS=${local.site}",
    "WEB_ORIGIN=${local.origin}",
    # Refresh cookies need HTTPS to be stored by browsers; without a domain sessions do not survive a reload.
    "COOKIE_SECURE=${var.domain == "" ? "false" : "true"}",
    # Car routing: own OSRM for osrm_cities (Compose services osrm-<city>); every other city,
    # including those an admin adds, uses osrm_default_url, paced to the public server's policy
    # (one request at a time, one per second). The admin can set another server per city.
    "CONTAINER_OSRM_URLS=${join(",", [for c in var.osrm_cities : "${c}=http://osrm-${c}:5000"])}",
    "CONTAINER_OSRM_DEFAULT_URL=${var.osrm_default_url}",
    "CONTAINER_OSRM_PARALLEL=4",
    "CONTAINER_OSRM_MIN_INTERVAL_MS=0",
    "CONTAINER_OSRM_DEFAULT_PARALLEL=1",
    "CONTAINER_OSRM_DEFAULT_MIN_INTERVAL_MS=1000",
    "CONTAINER_GEOCODER_URL=${var.geocoder_url}",
    # Monitoring (profile `monitoring`): Grafana's admin password and its address.
    "GRAFANA_ADMIN_PASSWORD=${random_password.grafana.result}",
    "GRAFANA_SITE_ADDRESS=${local.grafana == "" ? "http://grafana.localhost" : local.grafana}",
    "GRAFANA_ROOT_URL=${local.grafana == "" ? "http://localhost:3000" : "https://${local.grafana}"}",
    "GRAFANA_COOKIE_SECURE=${local.grafana == "" ? "false" : "true"}",
    # Alerts (B.9): Telegram, and the dead man's switch of the external check.
    "ALERT_TELEGRAM_BOT_TOKEN=${var.telegram_bot_token}",
    "ALERT_TELEGRAM_CHAT_ID=${var.telegram_chat_id}",
    "ALERT_DEADMAN_URL=${var.deadman_url}",
    # Object storage (plan I.3): archives and artifacts of transit-data, nightly backups.
    "STORAGE_DRIVER=${local.bucket ? "s3" : "fs"}",
    "S3_ENDPOINT=${local.bucket ? "https://${var.object_storage_location}.your-objectstorage.com" : ""}",
    "S3_REGION=${var.object_storage_location}",
    "S3_BUCKET=${var.object_storage_bucket}",
    "S3_ACCESS_KEY_ID=${var.object_storage_access_key}",
    "S3_SECRET_ACCESS_KEY=${var.object_storage_secret_key}",
    # Profiles for deployments by CI (infra/deploy/deploy.sh reads them from this file).
    "COMPOSE_PROFILES=full${var.monitoring ? ",monitoring" : ""}",
    "",
  ])

  # The monitoring file is always given; its services start only with the profile `monitoring`.
  compose = "docker compose -p heatmap --env-file ${var.app_dir}/.env.vps -f infra/compose/docker-compose.yml -f infra/compose/monitoring.yml -f infra/compose/vps.yml --profile full${var.monitoring ? " --profile monitoring" : ""}"
}

resource "random_password" "db" {
  for_each = toset(local.db_roles)
  length   = 32
  special  = false
}

resource "random_password" "rabbitmq" {
  length  = 32
  special = false
}

resource "random_password" "grafana" {
  length  = 24
  special = false
}

resource "random_password" "demo" {
  length  = 20
  special = false
}

resource "tls_private_key" "jwt" {
  algorithm = "ED25519"
}

resource "terraform_data" "deploy" {
  # Redeploy when the code version or the configuration changes.
  triggers_replace = [var.git_ref, sha256(local.env_file), var.host, join(",", var.osrm_cities), var.monitoring, var.deploy_public_key]

  connection {
    type        = "ssh"
    host        = var.host
    user        = var.ssh_user
    private_key = file(pathexpand(var.ssh_private_key_path))
    timeout     = "2m"
  }

  # 1. Docker Engine, Compose and Buildx from the distribution, git, a firewall that only lets
  #    SSH, HTTP and HTTPS in.
  provisioner "remote-exec" {
    inline = [
      "set -e",
      "export DEBIAN_FRONTEND=noninteractive",
      "sudo apt-get update -q",
      "sudo apt-get install -y -q docker.io docker-compose-v2 docker-buildx git ufw",
      "sudo systemctl enable --now docker",
      "sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw --force enable",
      # Building images and OSRM data needs memory in peaks; a swap file absorbs them.
      "if [ ! -f /swapfile ] && [ -z \"$(swapon --show --noheadings)\" ]; then sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab > /dev/null; fi",
      "sudo mkdir -p ${var.app_dir} && sudo chown ${var.ssh_user} ${var.app_dir}",
      # The key of the CI pipeline (deployments only), added once.
      "${var.deploy_public_key == "" ? "true" : "mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF '${var.deploy_public_key}' ~/.ssh/authorized_keys || echo '${var.deploy_public_key}' >> ~/.ssh/authorized_keys)"}",
    ]
  }

  # 2. The env file (secrets) goes straight to the server, readable by its owner only.
  provisioner "file" {
    content     = local.env_file
    destination = "${var.app_dir}/.env.vps"
  }

  # 3. Code at the requested version, images built on the server, stack started and healthy.
  provisioner "remote-exec" {
    inline = [
      "set -e",
      "chmod 600 ${var.app_dir}/.env.vps",
      "if [ -d ${var.app_dir}/src/.git ]; then git -C ${var.app_dir}/src fetch -q --tags origin; else git clone -q ${var.repository_url} ${var.app_dir}/src; fi",
      "cd ${var.app_dir}/src",
      "git checkout -q --force ${var.git_ref}",
      # A branch moves to its latest commit; a tag or a commit stays as checked out.
      "if git show-ref -q --verify refs/remotes/origin/${var.git_ref}; then git reset -q --hard origin/${var.git_ref}; fi",
      # Own OSRM for the requested cities: data prepared once (download + extract), then the
      # service started by name (profile osrm is not active, naming a service starts it anyway).
      "for city in ${join(" ", var.osrm_cities)}; do [ -f infra/osrm/data/$city/.ready ] || sudo infra/osrm/build.sh $city; sudo ${local.compose} up -d osrm-$city; done",
      # Object storage on: what transit-data kept on the volume so far is copied to the bucket once
      # (sync copies only what is missing); the nightly backup to the bucket runs from cron.
      "${local.bucket ? "sudo infra/backup/storage-to-bucket.sh" : "true"}",
      "${local.bucket ? "echo '30 2 * * * root ${var.app_dir}/src/infra/backup/backup.sh >> /var/log/dasiah-backup.log 2>&1' | sudo tee /etc/cron.d/dasiah-backup > /dev/null" : "sudo rm -f /etc/cron.d/dasiah-backup"}",
      # Monitoring switched off: its containers go (their data volumes stay); switched on, the
      # profile above starts them with the rest.
      "${var.monitoring ? "true" : "sudo infra/compose/monitoring-off.sh heatmap"}",
      "sudo ${local.compose} up -d --build --wait --wait-timeout 900",
      # Now the images built here run: a later CI deployment rolls back to these, not to its last tag.
      "rm -f ${var.app_dir}/deployed.env",
      # Images and build cache of earlier deployments.
      "sudo docker image prune -f > /dev/null && sudo docker builder prune -f --filter until=168h > /dev/null",
      "sudo ${local.compose} ps --format '{{.Service}} {{.Status}}'",
    ]
  }
}
