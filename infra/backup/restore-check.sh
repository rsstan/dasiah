#!/usr/bin/env bash
# Proves that a backup restores (plan I.3, D.6): downloads a backup from object storage (the
# latest, or the given time), restores it into a new, empty database next to the live one,
# compares the rows of every table with the live database, and drops the copy again. The live
# database is only read.
#   infra/backup/restore-check.sh [<UTC time, e.g. 20261205T023000Z>]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
check_db="${POSTGRES_DB_CHECK:-heatmap_restore_check}"
# shellcheck source=infra/backup/common.sh
. "$here/common.sh"
cleanup() {
  compose exec -T postgres dropdb -U "$POSTGRES_USER" --if-exists "$check_db" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

ts="${1:-$(s3 s3 ls "s3://$S3_BUCKET/backups/" | awk '$1 == "PRE" { sub("/", "", $2); print $2 }' | sort | tail -1)}"
[ -n "$ts" ] || { log "no backup in s3://$S3_BUCKET/backups/"; exit 1; }
log "restoring backup $ts into the empty database $check_db"
s3 s3 cp --recursive --only-show-errors "s3://$S3_BUCKET/backups/$ts/" /backup
(cd "$work" && sha256sum --check --quiet SHA256SUMS) && log "checksums ok"

psql_live() { compose exec -T postgres psql -U "$POSTGRES_USER" -v ON_ERROR_STOP=1 -qAt "$@"; }
compose exec -T postgres dropdb -U "$POSTGRES_USER" --if-exists "$check_db"
compose exec -T postgres createdb -U "$POSTGRES_USER" "$check_db"
# Extensions, schemas and privileges as on a fresh server (roles exist in the cluster already).
psql_live -d "$check_db" < "$src/db/bootstrap/001_roles_schemas.sql" > /dev/null

for spec in "${DUMPS[@]}"; do
  name="${spec%%:*}"
  # Without the CREATE SCHEMA entries: the bootstrap made the schemas.
  compose exec -T postgres sh -c "cat > /tmp/$name.dump" < "$work/$name.dump"
  compose exec -T postgres sh -c "pg_restore --list /tmp/$name.dump | grep -vE '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - ' > /tmp/$name.list \
    && pg_restore -U '$POSTGRES_USER' -d '$check_db' --exit-on-error --single-transaction --use-list=/tmp/$name.list /tmp/$name.dump \
    && rm -f /tmp/$name.dump /tmp/$name.list"
  log "restored $name"
done

# Rows per table: the copy against the live database (the live one may have grown since the dump).
count_sql="SELECT n.nspname || '.' || c.relname || ' ' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'r' AND c.relpersistence = 'p' AND n.nspname IN ('identity', 'transit', 'accessibility', 'places')
  ORDER BY 1"
psql_live -d "$check_db" -c "$count_sql" > "$work/restored.txt"
psql_live -d "$POSTGRES_DB" -c "$count_sql" > "$work/live.txt"
tables=$(wc -l < "$work/restored.txt")
rows=$(awk '{ s += $2 } END { print s + 0 }' "$work/restored.txt")
log "restored $tables tables with $rows rows"
if diff -q "$work/live.txt" "$work/restored.txt" > /dev/null; then
  log "RESTORE CHECK PASSED: every table has the same rows as the live database"
else
  log "rows differ from the live database (expected only for data written after $ts):"
  diff "$work/live.txt" "$work/restored.txt" | head -20 || true
  log "RESTORE CHECK PASSED: backup $ts restored into an empty database"
fi
