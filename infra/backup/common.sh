# shellcheck shell=bash disable=SC2034,SC2154
# (DUMPS and the functions are used by the scripts that source this file; they set `work`.)
# Shared by backup.sh and restore-check.sh: settings from the server's env file, Compose, S3.
# Sourced, not run.
app_dir="${APP_DIR:-/opt/heatmap}"
env_file="${ENV_FILE:-$app_dir/.env.vps}"
src="${BACKUP_SRC:-$app_dir/src}"
project="${COMPOSE_PROJECT:-heatmap}"
read -r -a compose_files <<< "${COMPOSE_FILES:-infra/compose/docker-compose.yml infra/compose/monitoring.yml infra/compose/vps.yml}"
AWS_CLI_IMAGE="${AWS_CLI_IMAGE:-amazon/aws-cli:2.41.2}"

# One value of the env file (the file is not sourced: values are not shell syntax).
setting() { sed -n "s/^$1=//p" "$env_file" | tail -1; }

POSTGRES_USER="$(setting POSTGRES_USER)"; POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="$(setting POSTGRES_DB)"; POSTGRES_DB="${POSTGRES_DB:-heatmap}"
S3_ENDPOINT="${S3_ENDPOINT:-$(setting S3_ENDPOINT)}"
S3_REGION="${S3_REGION:-$(setting S3_REGION)}"
S3_BUCKET="${S3_BUCKET:-$(setting S3_BUCKET)}"
S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-$(setting S3_ACCESS_KEY_ID)}"
S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-$(setting S3_SECRET_ACCESS_KEY)}"
: "${S3_BUCKET:?no S3_BUCKET in $env_file: backups go to object storage}"

log() { echo "[backup $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

compose() {
  local args=()
  for f in "${compose_files[@]}"; do args+=(-f "$f"); done
  (cd "$src" && docker compose -p "$project" --env-file "$env_file" "${args[@]}" "$@")
}

# The AWS CLI in a container, with the work directory mounted at /backup.
s3() {
  docker run --rm -i --network host -v "$work:/backup" -w /backup \
    -e AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
    -e AWS_DEFAULT_REGION="${S3_REGION:-nbg1}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=when_required -e AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    "$AWS_CLI_IMAGE" --endpoint-url "$S3_ENDPOINT" "$@"
}

# The dumps of db-backup.sh: one per service schema, custom format (pg_restore can pick objects).
DUMPS=("identity:-n identity" "transit:-n transit -n transit_staging" "accessibility:-n accessibility" "places:-n places")
