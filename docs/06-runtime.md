# 6. Runtime: local stack, configuration, observability, CI, deployment

## Local stack (`infra/compose/docker-compose.yml`)

| Container | Image (pin a tag) | Port | Notes |
| --- | --- | --- | --- |
| `postgres` | `postgis/postgis:16-*` | 5432 | `db/bootstrap` mounted into `/docker-entrypoint-initdb.d`; data volume |
| `db-init` | `heatmap/tools` (repo) | – | Profile `full`, one-shot (`infra/compose/init.sh`): bootstrap and role passwords, all migrations as `app_admin`, reference data, the `waw` grid and the testville seed (demo accounts); each step idempotent or skipped |
| `rabbitmq` | `rabbitmq:*-management` | 5672, 15672 | Exchanges, queues and DLX are declared by the services from the topology in `contracts/asyncapi` |
| `redis` | `redis:*-alpine` | 6379 | Gateway rate limits only |
| `osrm-waw`, `osrm-vno` | `ghcr.io/project-osrm/osrm-backend:v26.4.0` | 5001, 5002 | Profile `osrm`. Data prepared by `infra/osrm/build.sh <city>` (Geofabrik extract, MLD) into `infra/osrm/data/<city>`; without data use the stub |
| `osrm-stub`, `geocoder-stub` | `heatmap/tools` (repo) | – | Profile `full`: car times as straight line x 1.4 at 36 km/h + 60 s; Photon-compatible testville addresses. Replaced by real ones with `CONTAINER_OSRM_URLS`, `CONTAINER_OSRM_DEFAULT_URL`, `CONTAINER_GEOCODER_URL`; never started on the VPS |
| `jaeger` | `jaegertracing/jaeger` (v2) | 16686, 4318 | OTLP HTTP in, UI out |
| `identity`, `transit-data`, `accessibility`, `places` | `heatmap/<name>` (repo) | 3001–3004 | Not published to the host; `transit-data` keeps raw feeds and artifacts in the volume `transitstorage` |
| `gateway` | `heatmap/gateway` (repo) | 8080 (`GATEWAY_PORT`) | The only published API port; behind `web` it trusts `X-Forwarded-For` |
| `web` | `heatmap/web` (repo, Caddy) | 8000 (`WEB_PORT`) | Built frontend and `/api` proxied to the gateway; locally during development the Vite dev server on 5173 does the same |

Profiles: `infra` (databases, broker, tracing) for running services with `pnpm dev`; `full` for
everything in containers (`pnpm full:up`, then http://localhost:8000; `pnpm full:down`); `osrm` for
real car routing. Every container of `full` has a health check and starts only when what it
needs is healthy (`db-init` must have completed), so `up --wait` returns when the page works.
In `full` the secrets come from the env file by name (`DB_PASSWORD_*`, `JWT_PRIVATE_KEY`, ...);
the other settings are fixed in the Compose file for the container network.

Local trial with Docker only: `compose.yaml` in the repository root includes the Compose file
with `infra/compose/local.yml` (only the map, Jaeger UI and RabbitMQ UI published; project
`heatmap-local`). `compose.setup.yaml` runs `scripts/setup-env.ts` in a Node container to create
`.env` or add what it lacks (random passwords, Ed25519 key, `COMPOSE_PROFILES=full`); then
`docker compose up -d --build --wait`. `.gitattributes` keeps LF line endings so the scripts that
run in containers also work from a Windows checkout. `GET /health` on the web container returns
the gateway's aggregated readiness.

Single VPS: `infra/compose/vps.yml` on top of `full` publishes only the web container (80, and
443 with `SITE_ADDRESS` set to a domain, for which Caddy obtains the certificate) and keeps every
other port internal; `infra/terraform/vps` applies it over SSH to any Ubuntu/Debian server with
generated secrets (`.env.vps` on the server, the Terraform state locally; both private).

End-to-end stack: `pnpm e2e:up` runs `full` as a separate project `heatmap-e2e` with fresh
volumes, secrets generated into `.e2e/.env` (git-ignored, never the root `.env`) and only the web
page published (`E2E_WEB_PORT`, default 8088); `pnpm e2e` runs the Playwright suite against it;
`pnpm e2e:down` removes it with its volumes. It runs next to a development stack. Rate limits keep
the values of the contracts but are counted per 10 s instead of per minute
(`RATE_LIMIT_WINDOW_S`), so repeated runs from one address do not hit them.

Host ports come from `.env` (`PG_PORT`, `AMQP_PORT`, `REDIS_PORT`, ...), so the stack can run next to
another local PostgreSQL. `scripts/with-env.sh` exports `.env` and the matching `PG*` variables;
`scripts/db-as.sh <role>` runs `psql` as a role with its password from the environment.

First start: `pnpm infra:up` (bootstrap SQL runs on an empty volume), then `pnpm db:passwords`.

City grids: `pnpm transit:grid --city waw` (and `vno`) after the first migration. GTFS by hand:
`pnpm transit:import --source waw_ztm --file data/gtfs/<file>.zip --activate` (`data/` is ignored by Git).

Map page locally (services and gateway running, see the README): `pnpm web:dev`, then
http://localhost:5173. The dev server proxies `/api` to `GATEWAY_URL` (default
http://localhost:8080), so the browser sees one origin: no CORS preflight, and the refresh cookie
(path `/api/v1/auth`) works as in production, where Caddy does the same. `pnpm web:build` writes
static files to `apps/web/dist`; `pnpm web:analyze` also writes a bundle report
(`apps/web/dist/stats.html`). `scripts/lighthouse.sh [base-url]` runs Lighthouse (desktop and
mobile) against a running production build, by default the end-to-end stack; results in
`docs/evidence/frontend-performance.md`. The Admin tab (coverage, import, feed versions, activation) is
shown to accounts with role `admin`, e.g. `demo.admin@example.com` from `pnpm db:seed:test`.

Root scripts (`package.json`): `dev`, `build`, `lint`, `typecheck`, `test`, `test:int`, `web:dev`, `web:build`, `web:analyze`,
`db:bootstrap`, `db:migrate`, `db:seed`, `db:seed:test`, `db:smoke`, `db:dict`,
`contracts:lint`, `contracts:gen`, `e2e`.

## Configuration

Environment variables, validated at start with a schema; `.env.example` lists all names.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `SERVICE_NAME`, `PORT`, `LOG_LEVEL` | all | Basics |
| `DATABASE_URL` | services | Connection as `svc_<name>`; never `postgres` or `app_admin` |
| `AMQP_URL` | services | RabbitMQ |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | all | Jaeger OTLP endpoint |
| `JWT_PRIVATE_KEY` (Ed25519, PKCS#8 PEM, `\n`-escaped), `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`, `ACCESS_TTL_S`, `REFRESH_TTL_S`, `REFRESH_REUSE_GRACE_S` (default 30), `COOKIE_SECURE`, `LOGIN_MAX_FAILURES`, `LOGIN_LOCK_WINDOW_S`, `TRUST_PROXY` | identity | Token signing (EdDSA), refresh cookie, lockout after repeated failed sign-ins |
| `IDENTITY_URL`, `TRANSIT_URL`, `ACCESSIBILITY_URL`, `PLACES_URL`, `REDIS_URL`, `WEB_ORIGIN` (comma-separated), `JWT_ISSUER`, `JWT_AUDIENCE`, `UPSTREAM_TIMEOUT_MS`, `ACCESSIBILITY_TIMEOUT_MS`, `BREAKER_THRESHOLD`, `BREAKER_HALF_OPEN_MS`, `RATE_LIMIT_WINDOW_S`, `BODY_LIMIT_BYTES`, `TRUST_PROXY` | gateway | Upstreams, token checks, limits store, CORS, resilience |
| `TRANSIT_URL`, `REDIS_URL` (cache, optional), `TRANSIT_TIMEOUT_MS`, `CITIES` (default empty = every enabled city of transit-data), `TIMETABLE_CACHE_SIZE`, `OSRM_URLS` (`city=url` pairs, own servers), `OSRM_DEFAULT_URL` (other cities), `OSRM_DEFAULT_PARALLEL`, `OSRM_DEFAULT_MIN_INTERVAL_MS` (1 and 1000: public server), `ALGO_VERSION`, `MAX_PARALLEL_CALCS`, `CAR_TIME_FACTOR`, `CAR_OVERHEAD_S` (default 300 s: parking and walking), `CAR_TRAFFIC` (traffic factor by departure hour), `OSRM_TIMEOUT_MS`, `OSRM_CHUNK_SIZE`, `OSRM_PARALLEL`, `OSRM_MIN_INTERVAL_MS` (pacing towards own servers), `MAX_QUEUED_CALCS`, `PURGE_INTERVAL_MS`, `TIMETABLE_RETRY_MS` (default 30 s) | accessibility | Upstreams, timetables in memory, method parameters |
| `TRANSIT_URL`, `REDIS_URL` (cache, optional), `GEOCODER_PROVIDER` (`photon` default, `nominatim`), `GEOCODER_URL`, `GEOCODER_MIN_INTERVAL_MS` (default 1000), `GEOCODER_TIMEOUT_MS`, `GEOCODE_CACHE_TTL_S` (default 30 days), `TRUST_PROXY` | places | City bounding boxes, geocoder selection, throttling and cache lifetime |
| `GATEWAY_URL` (dev server only), `VITE_MAP_STYLE_URL`, `VITE_MAP_STYLE_URL_DARK` (basemap styles of the light and the dark theme; default OpenFreeMap Positron and Dark, must credit OpenStreetMap) | web | API target and basemap |
| `STORAGE_DRIVER` (`fs`; `s3` in phase 10), `STORAGE_PATH` or `S3_BUCKET`, `DOWNLOAD_TIMEOUT_MS`, `MAX_DOWNLOAD_BYTES`, `IMPORT_STATEMENT_TIMEOUT_MS`, `MAX_STOPS_OUTSIDE_SHARE`, `REDIS_URL` (cache, optional), `BOUNDARY_SEARCH_URL` (Nominatim, default the public one), `BOUNDARY_SEARCH_TIMEOUT_MS`, `MAX_GRID_CELLS` (default 30 000) | transit-data | Raw GTFS and artifacts; import limits, all off by default |

## Platform package (`packages/common`, `@heatmap/common`)

| Module | Provides |
| --- | --- |
| `config` | `loadConfig(schema)` with zod; `baseConfigSchema` (`SERVICE_NAME`, `PORT`, `HOST`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS`, `OTEL_EXPORTER_OTLP_ENDPOINT`), `databaseConfigSchema` (`DATABASE_URL`, `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`); all problems reported at once, values never echoed |
| `context` | `AsyncLocalStorage` with correlation id and caller; `runWithContext`, `currentCorrelationId` |
| `logger` | pino JSON with `time`, `level`, `service`, `msg`, `correlation_id`, `trace_id`, `span_id`; redaction by key |
| `tracing`, `otel-register` | OpenTelemetry SDK (HTTP, fetch, pg), OTLP export, `withSpan`, trace headers for messages |
| `server` | `createServer` (correlation id, context, request log, problem+json, health, readiness checks, 503 while draining) and `runServer` (SIGTERM/SIGINT shutdown with timeout) |
| `errors` | `ValidationError` 400, `UnauthorizedError` 401, `ForbiddenError` 403, `NotFoundError` 404, `ConflictError` 409, `UnprocessableError` 422, `TooManyRequestsError` 429, `ServiceUnavailableError` 503, `UpstreamError` 502 |
| `db` | `createPool` (statement timeout), `assertServiceRole` (refuses superuser, `app_admin` and its members, CREATEROLE/CREATEDB/BYPASSRLS), `createDatabase` (Drizzle), `transaction` / `withTransaction` (set `app.correlation_id` and `app.traceparent`), `databaseError` (the PostgreSQL error behind a Drizzle error), `pingDatabase` |
| `messaging` | `Broker` (connection with automatic recovery, declares the topology from `@heatmap/contracts`), `OutboxPublisher` (confirms, retention, delete-after-publish for events with a user id), `EventConsumer` (envelope validation, inbox, correlation and trace restore, retries with backoff, dead-lettering) |
| `http-client` | `HttpClient`: per-attempt timeout, retry with backoff and jitter for GET/HEAD, circuit breaker, correlation id header |

`packages/common/examples/sample-service.ts` is a minimal service built from it.

`packages/testing` (`@heatmap/testing`) starts PostGIS with the real bootstrap, role passwords,
the service's migrations and reference data, and RabbitMQ; integration tests connect as the
service's own `svc_*` role.

New services start from `templates/service` (`pnpm new:service <name> --schema <schema> --port <port>`):
`app.ts` assembles the service (also used by integration tests through `app.inject()`), `main.ts`
only starts it; config
with database and broker, `assertServiceRole`, broker with outbox publisher and consumer,
readiness checks for database and broker, shutdown order (consumer, outbox, broker, pool).

## Caches

Redis holds the rate-limit counters of the gateway and, since plan B.6, a few hot answers of the
services (`packages/common/src/cache.ts`). Each service writes only under its own key prefix,
as it writes only to its own schema:

| Key | Service | Lifetime | Cleared |
| --- | --- | --- | --- |
| `transit-data:cities:enabled` | transit-data | 5 min | feed activation; a city added, renamed, hidden or shown |
| `accessibility:legend:all` | accessibility | 1 h | (reference data; changes only with a deployment) |
| `accessibility:results:<calculation id>` | accessibility | until the calculation expires (at most 24 h) | never needed: a finished map does not change |
| `places:geocode:<city>:<sha256 of the query>` | places | 1 day (at most `GEOCODE_CACHE_TTL_S`) | not stored when the answer is the fallback from an expired database entry |

The cache is optional: without `REDIS_URL`, or while Redis is down, every answer is computed
(nothing fails); lookups are counted in `cache_requests_total{cache, result=hit|miss|error}` in
the process's Prometheus registry (`packages/common/src/metrics.ts`).

## Images

One Dockerfile for every Node service: `infra/docker/service.Dockerfile`, build argument
`SERVICE` (e.g. `services/identity`). Stage 1 installs production dependencies of that service
and its workspace packages only (`pnpm install --prod --filter "{./$SERVICE}..."`); stage 2 copies
them with the sources, runs as user `node` with root-owned read-only files, and checks
`/health/ready` (start period 60 s and 5 retries, so a slow start on a busy machine or CI runner
is not taken for a failure). There is no build step: Node strips the types at run time, so the workspace
layout is kept (Node does not strip types under `node_modules`).

`infra/docker/web.Dockerfile`: Vite build, then `caddy` serving the files (hashed assets cached
for a year, `index.html` revalidated) and proxying `/api/*` to the gateway (`infra/web/Caddyfile`).

`infra/docker/tools.Dockerfile`: the workspace with development dependencies and `psql`, for the
one-shot `db-init` job and the two stubs only (it has its own `.dockerignore` so that `db/` and
`fixtures/` are included). It is large (about 1.5 GB) because pnpm always installs the workspace
root's development tools; it is never deployed.

## Observability

- **Logs:** pino JSON to stdout. Base fields `service`, `correlation_id`, `trace_id`. Request
  log on completion with method, route, status, duration. Redaction list for `authorization`,
  `cookie`, `password`, `email`, `addressText`.
- **Correlation:** gateway creates the id; `packages/common` propagates it through
  `AsyncLocalStorage`, the HTTP client and the message publisher/consumer.
- **Tracing:** OpenTelemetry started before any other import
  (`node --import @heatmap/common/otel src/main.ts`; no-op without `OTEL_EXPORTER_OTLP_ENDPOINT`). One trace
  covers browser request -> gateway -> service -> PostgreSQL / OSRM / RabbitMQ -> consumer.
  Manual spans: `raptor.query`, `osrm.table.batch`, `gtfs.copy`, `gtfs.promote`.
- **Health:** liveness and readiness endpoints; Compose healthchecks use readiness.
- **Monitoring (optional):** the Compose profile `monitoring` in
  `infra/compose/monitoring.yml` (decision of 2026-12-01, plan B.6a). Off by default; the
  application runs the same without it (the services keep `/metrics` and log to stdout).
  Locally `pnpm monitoring:up` / `pnpm monitoring:down` (Prometheus on http://127.0.0.1:9090); on
  a VPS the Terraform variable `monitoring` (`true` starts the profile, `false` removes its
  containers by the label `heatmap.monitoring=true` and keeps their data volumes). Contents:
  Prometheus (15 days, at most 2 GB), node-exporter (the server), cAdvisor (the containers) and
  Grafana with the dashboards "Services" and "Server and containers" provisioned from
  `infra/monitoring/grafana` (B.7); Loki (7 days) and its collector Grafana Alloy with the
  dashboard "Logs" (B.8); Alertmanager with four alert rules to Telegram and the `Watchdog` to an
  external check (B.9; `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`, `ALERT_DEADMAN_URL`,
  all optional). `pnpm monitoring:check` validates every monitoring configuration and runs the
  unit tests of the alert rules (CI job `monitoring`).
- **Central logs (with the profile):** Alloy reads the stdout of every container of the Compose
  project through the Docker socket (read-only) and sends it to Loki
  (`infra/monitoring/alloy/config.alloy`). Labels: `service` (the Compose service) and `level`;
  `correlation_id` and `trace_id` are structured metadata of each line (searchable, not indexed).
  In Grafana, dashboard "Logs": a correlation id shows that request in every service, in order;
  Explore takes LogQL such as `{service="accessibility"} | correlation_id="<id>"`. The same
  redaction applies as on stdout (no passwords, tokens, emails or addresses).
  Grafana: locally http://127.0.0.1:3000 (user `admin`, `GRAFANA_ADMIN_PASSWORD`); on a VPS
  `https://grafana.<domain>` through the web server (Terraform outputs `grafana_url`,
  `grafana_password`; an A record for `grafana.<domain>` is needed). Prometheus has no public
  address.
- **Metrics:** every service and the gateway serve `GET /metrics` (`packages/common/src/metrics.ts`,
  inside the network only; the gateway does not route it, the web server does not expose it):
  `http_request_duration_seconds{method, route, status}` (route template, never the raw URL),
  the process figures of prom-client (CPU, memory, event loop, GC), `cache_requests_total`, and in
  accessibility `calculations_total{city, outcome}` and `calculation_duration_seconds{city}`.
- **Evidence for the defence:** a Jaeger screenshot of one calculation trace and a log excerpt
  filtered by one `correlation_id` across three services go into `docs/evidence/`.

## Tests

Strategy, commands, coverage and gates: [specs/testing.md](../specs/testing.md).

| Level | Tool | Scope |
| --- | --- | --- |
| Unit | Vitest | RAPTOR, walking model, GTFS parsing, validation, policies; web: hexagon merging by zoom, legend classes, API client and polling, query retry policy, URL state, session (restore, refresh once on 401, no overlapping refreshes, sign-out), city filter, error policy and toasts, logger; component tests in jsdom (`*.test.tsx`, Testing Library, helpers in `apps/web/src/shared/test/render.tsx`: memory router, fresh query client, fetch answered from a table): sign-in form, places list, route guards, home page, error boundaries |
| Database | `db/tests/smoke.sql` | Constraints, triggers, procedures, masking, privileges |
| Integration | Vitest + Testcontainers (PostGIS, RabbitMQ) | Repositories, outbox/inbox, import of `testville`, endpoints of one service; several services together in `tests/cross-service` (account erasure) |
| Contract | OpenAPI response validation in integration tests; AsyncAPI schema validation of published events | Code matches contracts |
| End to end | Playwright (`tests/e2e`, installed Chrome, one worker) against the `full` profile with `testville`, the OSRM stub and the geocoder stub | Address search, heatmap, cell popup, shareable URL from the cache, origin outside the city, city without a timetable; routes (cities on the home page and their routes, unknown city, old links, 404, sign-in and return, back/forward, 403 on `/admin`, a saved place opening its city); register, save place, session after reload, history, delete account (credentials then refused); admin coverage, versions, unknown source |
| Load | k6 (`scripts/load.sh`, `tests/load`) | Success or a deliberate 503/429 under load, recovery; results in `docs/evidence/load.md` |

## CI (GitHub Actions)

On push to `develop` or `main`: lint only. On pull request: install, lint, typecheck, unit tests, contracts lint, database job (bootstrap,
migrate up/down/up, seeds, smoke test, data dictionary diff), integration tests, end-to-end job
(builds every image, `pnpm e2e:up`, `pnpm e2e`; on failure the Playwright report, traces and
container logs are kept as an artifact for 7 days).
Planned (phase 10): image publishing and deployment.

## Deployment

- **Provisioning: Terraform** (`infra/terraform/vps`): Docker, firewall, swap, the secrets in
  `/opt/heatmap/.env.vps` (mode 600), OSRM data, the first start with images built on the server.
  Also when a variable changes (domain, monitoring, cities with own OSRM, alert settings).
- **Every merge into `main`: CI/CD** (`.github/workflows/ci.yml`, plan B.10): all checks
  (lint, audit, types, unit and integration tests with coverage thresholds, contracts,
  database, end-to-end, monitoring configuration); then the images are built and pushed to
  GitHub Container Registry as `ghcr.io/<owner>/<repo>/<name>:<commit>` (and `:main`); then the
  job `deploy` (environment `production`, one at a time) logs the server in to the registry with
  the run's own token, runs `infra/deploy/deploy.sh <commit>` over SSH and logs out again.
- **`deploy.sh` on the server:** checks out the commit, pulls its images, `docker compose up -d
  --wait` (db-init runs the migrations first; the services start only after it; `--wait` waits
  until every container is healthy). On any failure it starts the previous images and commit
  again (rollback, exit 1); the deployed version is recorded in `/opt/heatmap/deployed.env`.
  Migrations only add, so the previous version works on the new schema. Tested by
  `scripts/deploy-test.sh` (a good version deployed, a broken one rolled back).
- **Keys and secrets:** a dedicated SSH key for deployments (`deploy_public_key` in Terraform,
  its private half the GitHub secret `DEPLOY_SSH_KEY`); `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`
  (pinned host key); the repository variable `DEPLOY_ENABLED=true` switches the job on. The
  application's secrets never leave the server.

