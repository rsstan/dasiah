#!/usr/bin/env bash
# Copies what transit-data stored on its volume (raw GTFS archives, timetable artifacts) to the
# bucket, when the server switches to object storage (plan I.3). Idempotent: only missing or
# changed objects are copied. Run by the Terraform deployment before the services start.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=infra/backup/common.sh
. "$here/common.sh"
volume="${project}_transitstorage"
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  log "no volume $volume: nothing to copy"
  exit 0
fi
work="$(docker volume inspect -f '{{.Mountpoint}}' "$volume")"
for prefix in raw artifacts; do
  if [ -d "$work/$prefix" ]; then
    s3 s3 sync --only-show-errors "/backup/$prefix" "s3://$S3_BUCKET/$prefix"
    log "volume $prefix/ copied to s3://$S3_BUCKET/$prefix/"
  fi
done
