#!/usr/bin/env bash
# One-shot database initialisation for the `full` profile (service db-init, tools image).
# Safe to run on every start: each step is idempotent or skipped when already done.
set -euo pipefail
cd /app
export PGHOST="${PGHOST:-postgres}" PGPORT="${PGPORT:-5432}" PGDATABASE="${POSTGRES_DB:-heatmap}"

for _ in $(seq 1 60); do
  pg_isready -q -U "${POSTGRES_USER:-postgres}" && break
  sleep 1
done

scripts/db-bootstrap.sh            # roles, schemas (idempotent) and role passwords from the environment
node db/tools/migrate.ts           # every service's migrations, as app_admin
scripts/db-seed.sh                 # reference data (upserts)

count() { scripts/db-as.sh superuser -Atqc "$1"; }

# H3 grids: every city without cells, or whose cells are not at its resolution (a changed
# resolution, e.g. 9 -> 10 in migration 0007), gets its grid (re)built from its boundary; the
# access stops of its feeds are recomputed with it. The second hex digit of an H3 index is its
# resolution (89... = 9, 8a... = 10).
# Assigned first: with `set -e` a failing query stops this script (inside `for ... in $(...)` it
# would not).
stale_grids="$(count "SELECT c.code FROM transit.cities c
                       WHERE NOT EXISTS (SELECT 1 FROM transit.hex_cells h WHERE h.city_id = c.city_id)
                          OR EXISTS (SELECT 1 FROM transit.hex_cells h WHERE h.city_id = c.city_id
                                      AND substr(h.h3_index, 2, 1) <> to_hex(c.h3_resolution::int))
                       ORDER BY 1")"
for city in $stale_grids; do
  echo "grid of $city (re)built at its resolution"
  (cd services/transit-data && node src/cli/grid.ts --city "$city")
done
if [ "$(count "SELECT count(*) FROM identity.users WHERE email = 'demo.user@example.com'")" = 0 ]; then
  node db/seed/test/seed.ts        # testville active for waw, demo accounts and data
fi

# transit-data runs as user node and writes raw feeds and artifacts here.
if [ -d /data/storage ]; then
  chown -R node:node /data/storage
fi
echo "database ready"
