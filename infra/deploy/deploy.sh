#!/usr/bin/env bash
# Deploys one commit of the application on the server (plan B.10), called by the CI pipeline over
# SSH after every check passed on `main`:
#
#   infra/deploy/deploy.sh <commit>
#
# 1. remembers what runs now (images and commit), 2. checks out the commit (Compose files,
# migrations), 3. pulls its images from the registry, 4. starts them: db-init runs the migrations
# first, the services wait for it, `--wait` waits until every container is healthy. If any of this
# fails, the previous images and commit are started again (rollback) and the script exits with 1.
#
# The server's secrets stay where Terraform put them (.env.vps); the images carry no secret.
# Migrations only add (docs/03-database.md#versioning-of-the-structure), so the previous version
# keeps working on the new schema after a rollback.
#
# Environment (defaults are those of the VPS made by infra/terraform/vps):
#   IMAGE_REGISTRY   registry and repository of the images, e.g. ghcr.io/rsstan/dasiah (required)
#   APP_DIR          /opt/heatmap: holds .env.vps, deployed.env and the checkout in src/
#   COMPOSE_PROJECT  heatmap
#   COMPOSE_FILES    the Compose files, relative to the checkout
#   ENV_FILE         $APP_DIR/.env.vps
#   DEPLOY_GIT=0     do not check out (the checkout is managed elsewhere, e.g. in a test)
#   DEPLOY_PULL=0    do not pull (the images are already on the machine, e.g. in a test)
#   DEPLOY_WAIT_S    600: longest wait for healthy containers
#   DEPLOY_PRUNE=0   keep old images (on a development machine)
set -euo pipefail

target="${1:?usage: deploy.sh <commit>}"
registry="${IMAGE_REGISTRY:?set IMAGE_REGISTRY, e.g. ghcr.io/owner/repo}"
app_dir="${APP_DIR:-/opt/heatmap}"
src="${DEPLOY_SRC:-$app_dir/src}"
project="${COMPOSE_PROJECT:-heatmap}"
env_file="${ENV_FILE:-$app_dir/.env.vps}"
state="$app_dir/deployed.env"
read -r -a files <<< "${COMPOSE_FILES:-infra/compose/docker-compose.yml infra/compose/monitoring.yml infra/compose/vps.yml}"

# Profiles of this server (Terraform writes COMPOSE_PROFILES into the env file; full by default).
if [ -z "${COMPOSE_PROFILES:-}" ]; then
  COMPOSE_PROFILES="$(sed -n 's/^COMPOSE_PROFILES=//p' "$env_file" | tail -1)"
  export COMPOSE_PROFILES="${COMPOSE_PROFILES:-full}"
fi

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }

compose() {
  local args=()
  for f in "${files[@]}"; do args+=(-f "$f"); done
  (cd "$src" && docker compose -p "$project" --env-file "$env_file" "${args[@]}" "$@")
}

# What runs now: the last deployment by this script, or the images Terraform built on the server.
prev_registry=heatmap
prev_tag=local
prev_commit="$(git -C "$src" rev-parse HEAD 2>/dev/null || echo '')"
if [ -f "$state" ]; then
  # shellcheck disable=SC1090 # written by this script below
  . "$state"
  prev_registry="${DEPLOYED_REGISTRY:-$prev_registry}"
  prev_tag="${DEPLOYED_TAG:-$prev_tag}"
  prev_commit="${DEPLOYED_COMMIT:-$prev_commit}"
fi
log "now: $prev_registry:$prev_tag (commit ${prev_commit:-unknown}); deploying $target"

start() { # registry tag
  IMAGE_REGISTRY="$1" IMAGE_TAG="$2" compose up -d --no-build \
    --wait --wait-timeout "${DEPLOY_WAIT_S:-600}"
}

checkout() { # commit
  if [ "${DEPLOY_GIT:-1}" = 1 ]; then
    git -C "$src" fetch -q origin
    git -C "$src" checkout -q --force "$1"
  fi
}

deploy() {
  checkout "$target"
  if [ "${DEPLOY_PULL:-1}" = 1 ]; then
    log "pulling $registry:$target"
    IMAGE_REGISTRY="$registry" IMAGE_TAG="$target" compose pull --quiet
  fi
  log "starting (migrations first, then the services; waiting until healthy)"
  start "$registry" "$target"
}

if deploy; then
  printf 'DEPLOYED_REGISTRY=%s\nDEPLOYED_TAG=%s\nDEPLOYED_COMMIT=%s\n' "$registry" "$target" "$target" > "$state"
  log "deployed $registry:$target"
  compose ps --format '{{.Service}} {{.Status}}'
  # Images of earlier deployments, kept a week for a manual rollback (not in tests: DEPLOY_PRUNE=0).
  if [ "${DEPLOY_PRUNE:-1}" = 1 ]; then
    docker image prune -af --filter until=168h > /dev/null || true
  fi
  exit 0
fi

log "deployment of $target FAILED; containers that are not healthy:"
compose ps -a --format '{{.Service}} {{.Status}}' | grep -v '(healthy)' | grep -v 'Exited (0)' || true
log "rolling back to $prev_registry:$prev_tag"
if [ -n "$prev_commit" ]; then
  checkout "$prev_commit" || log "could not check out $prev_commit; the current checkout is used"
fi
if start "$prev_registry" "$prev_tag"; then
  log "rolled back to $prev_registry:$prev_tag; the failed version is not running"
  exit 1
fi
log "ROLLBACK FAILED as well: the stack needs a look by hand"
compose ps --format '{{.Service}} {{.Status}}' || true
exit 2
