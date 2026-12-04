#!/usr/bin/env bash
# Nightly database backup to object storage (plan I.3), run by cron on the server (Terraform):
#   1. one custom-format dump per service schema, made by pg_dump inside the PostgreSQL container
#      (the same version as the server), with SHA256SUMS;
#   2. uploaded to s3://<bucket>/backups/<UTC time>/ (Hetzner Object Storage, another location);
#   3. backups older than BACKUP_KEEP_DAYS (14) are deleted from the bucket.
# Roles and passwords are not in the dumps: they come from db/bootstrap and the env file.
# Restore: infra/backup/restore-check.sh (proves it), scripts/db-restore.sh (procedure).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# shellcheck source=infra/backup/common.sh
. "$here/common.sh"
ts="$(date -u +%Y%m%dT%H%M%SZ)"

for spec in "${DUMPS[@]}"; do
  name="${spec%%:*}"
  read -r -a schemas <<< "${spec#*:}"
  # Unlogged staging tables: structure only (--no-unlogged-table-data).
  compose exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom \
    --no-unlogged-table-data "${schemas[@]}" > "$work/$name.dump"
  [ -s "$work/$name.dump" ] || { log "empty dump of $name"; exit 1; }
done
(cd "$work" && sha256sum ./*.dump > SHA256SUMS)
log "dumped: $(cd "$work" && du -ch ./*.dump | tail -1 | cut -f1)"

s3 s3 cp --recursive --only-show-errors /backup "s3://$S3_BUCKET/backups/$ts/"
log "uploaded to s3://$S3_BUCKET/backups/$ts/"

keep="${BACKUP_KEEP_DAYS:-14}"
oldest="$(date -u -d "-$keep days" +%Y%m%dT%H%M%SZ)"
for old in $(s3 s3 ls "s3://$S3_BUCKET/backups/" | awk '$1 == "PRE" { sub("/", "", $2); print $2 }'); do
  if [[ "$old" < "$oldest" ]]; then
    s3 s3 rm --recursive --only-show-errors "s3://$S3_BUCKET/backups/$old/"
    log "deleted backup $old (older than $keep days)"
  fi
done
