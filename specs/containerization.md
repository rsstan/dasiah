# Containerization

Every part of DASIAH runs in a container: the four services, the gateway, the web client and the
jobs around them are built from this repository; PostgreSQL, RabbitMQ, Redis, Jaeger, OSRM and the
monitoring use official images. One command starts the whole system on any machine with Docker.

- **Dockerfiles:** [infra/docker](../infra/docker).
- **Compose files:** [infra/compose](../infra/compose):
  - `docker-compose.yml` (base);
  - `e2e.yml` (test);
  - `vps.yml` (production);
  - `monitoring.yml` (optional monitoring);
  - `debug.yml` (debugger).
- **Measurements:** [docs/evidence/containers.md](../docs/evidence/containers.md).

## Contents

- [How to run](#how-to-run)
- [Where each criterion is met](#where-each-criterion-is-met)
- [Architecture](#architecture)
- [Images](#images)
- [Containers](#containers)
- [Networks](#networks)
- [Volumes](#volumes)
- [Environment variables](#environment-variables)
- [Health, limits, restarts, shutdown, logs](#health-limits-restarts-shutdown-logs)
- [Build: layers, cache, clean-up](#build-layers-cache-clean-up)
- [Security](#security)
- [Environments and override files](#environments-and-override-files)
- [Monitoring and debugging](#monitoring-and-debugging)
- [Resources](#resources)

## How to run

Needs Docker with Compose v2 (and Node.js 24 with pnpm for the `pnpm` shortcuts; the plain
`docker compose` commands work without them).

```bash
cp .env.example .env            # then fill in the passwords and a JWT key (comments in the file)
pnpm full:up                    # = docker compose --env-file .env -f infra/compose/docker-compose.yml --profile full up -d --build --wait
open http://localhost:8000      # web client; demo accounts: see README
pnpm full:down                  # stop (data stays in the volumes)
```

- `pnpm monitoring:up` / `pnpm monitoring:down`: Prometheus, Grafana, Loki and the rest of the
  monitoring.
- `pnpm debug:up`: the same stack with debuggers.
- `pnpm e2e:up`: a throw-away test stack with its own secrets.
- Production: Terraform ([microservices.md](microservices.md#c-terraform-on-a-vps-production)), then
  the CI/CD pipeline ([cicd.md](cicd.md)).

## Where each criterion is met

**Minimum: images**

| Criterion | Where |
| --- | --- |
| A Dockerfile per service | Every service has its own image built from a Dockerfile: [service.Dockerfile](../infra/docker/service.Dockerfile) for the four services and the gateway (one shared recipe, the service and its port as build arguments `SERVICE` and `PORT`; why one file and not five: [Images](#one-recipe-for-the-node-services)); [web.Dockerfile](../infra/docker/web.Dockerfile); [tools.Dockerfile](../infra/docker/tools.Dockerfile) for the jobs |
| Layers in the right order | manifests and lock file first, install, sources last ([Build](#build-layers-cache-clean-up)) |
| `.dockerignore` | [.dockerignore](../.dockerignore) (services, web), [tools.Dockerfile.dockerignore](../infra/docker/tools.Dockerfile.dockerignore) |
| Settings from ENV, nothing hard-coded | every setting is an environment variable, validated at start ([Environment variables](#environment-variables)) |
| Volumes for persistent data | [Volumes](#volumes) |
| `EXPOSE` | services: their `PORT` (build argument per service); web: 80 and 443 |
| Size: back end < 1 GB, front end < 500 MB | services 353-375 MB, web 103 MB, tools 452 MB ([Images](#images)) |
| Caches removed, no build tools, multi-stage | multi-stage for services and web; pnpm store only as a build cache mount; `/root/.cache` removed in tools; `apk --no-cache` |
| No secrets in images | secrets only from the environment at run time; `.env*` excluded from the build context |
| Non-root user | `node` for the Node images, `caddy` (uid 10001) for web ([Security](#security)) |
| Versioned images, no `latest` | own images `:<commit>` from CI (`:local` when built locally); every third-party image pinned (`postgis/postgis:16-3.7`, `redis:8.8.4-alpine`, ...) |

**Minimum: Compose**

| Criterion | Where |
| --- | --- |
| `docker-compose.yml` for local deployment | [infra/compose/docker-compose.yml](../infra/compose/docker-compose.yml), commented |
| Everything starts with one command | `docker compose ... --profile full up` (`pnpm full:up`) |
| `depends_on` | services wait for `db-init` (migrations done) and RabbitMQ (healthy); accessibility for transit-data; the gateway for every service and Redis; web for the gateway |
| Isolated networks | `edge`, `app`, `data`, `monitoring` ([Networks](#networks)) |
| Volumes for the database and uploaded files | `pgdata`; `transitstorage` (GTFS archives and timetable artifacts) |
| Variables through `.env`, `.env.example` | [.env.example](../.env.example) with every name and a comment, no values |

**Minimum: documentation**

| Criterion | Where |
| --- | --- |
| Launch instructions | [How to run](#how-to-run), [README](../README.md) |
| Each image and its purpose | [Images](#images) |
| ENV variables with descriptions | [Environment variables](#environment-variables) |
| Container architecture diagram | [Architecture](#architecture) |
| Resource requirements | [Resources](#resources) |

**Maximum** (as far as it exists):

| Group | What exists |
| --- | --- |
| Advanced optimization | layer caching documented ([Build](#build-layers-cache-clean-up)); a code change rebuilds only the source layers; old images pruned after a deployment (a week kept); Alpine bases everywhere they exist |
| Production-ready | health check for every long-running container; memory and CPU limits for every container; graceful shutdown on SIGTERM (about 210 ms, exit 0); `restart: unless-stopped`; JSON logs to stdout |
| Extended configuration | separate files for test (`e2e.yml`), production (`vps.yml`), monitoring and debugging; secrets in a protected env file, never in images ([Security](#security)); network isolation, the database network internal on the VPS |
| Monitoring and debugging | Prometheus metrics of every service, cAdvisor for the containers, logs in Loki, Grafana dashboards; debug mode with the Node inspector (`debug.yml`) |

Not used, and why:
- a custom base image: the official `node:alpine` already is the smallest sensible base;
- distroless images: the health checks use `wget` from the Alpine base;
- Docker secrets (Swarm only): a mode-600 env file on the server, written by Terraform, instead.

## Architecture

The containers and how they talk (production, `vps.yml`; locally the same plus published ports
and the stand-ins):

```mermaid
flowchart LR
  user([Browser]) -->|443| web

  subgraph edge[network edge]
    web[web<br/>Caddy + React build]
    gateway[gateway]
    grafana[grafana]
  end
  subgraph app[network app]
    identity[identity]
    transit[transit-data]
    acc[accessibility]
    places[places]
    jaeger[jaeger]
    osrm[osrm-waw]
  end
  subgraph data[network data, internal]
    pg[(postgres)]
    mq[(rabbitmq)]
    redis[(redis)]
    init[db-init<br/>one-shot]
  end
  subgraph mon[network monitoring, optional]
    prom[prometheus]
    loki[loki]
    alloy[alloy]
    am[alertmanager]
  end

  web --> gateway
  web -.-> grafana
  gateway --> identity & transit & acc & places
  gateway --> redis
  acc --> transit
  acc --> osrm
  places --> transit
  identity & transit & acc & places --> pg
  identity & transit & acc & places --> mq
  transit & acc & places --> redis
  init --> pg
  identity & transit & acc & places -.traces.-> jaeger
  prom -.scrape.-> identity & gateway
  alloy -.logs.-> loki
  grafana --> prom & loki
  prom --> am
```

The build of the images:

```mermaid
flowchart LR
  src[repository] --> ctx[build context<br/>.dockerignore]
  ctx --> deps[stage deps<br/>manifests, pnpm install --prod]
  deps --> run[stage runtime<br/>node:alpine, USER node,<br/>only /app and sources]
  ctx --> wb[stage build<br/>vite build]
  wb --> caddy[caddy:alpine<br/>USER caddy, /srv]
  run --> reg[(ghcr.io/&lt;owner&gt;/&lt;repo&gt;/&lt;name&gt;:&lt;commit&gt;)]
  caddy --> reg
```

## Images

| Image | Purpose | Base, and why | Size | Main optimizations |
| --- | --- | --- | --- | --- |
| `identity`, `transit-data`, `accessibility`, `places`, `gateway` | the services and the API gateway (Fastify on Node.js 24) | `node:24.12.0-alpine`: the runtime the code is written for, the smallest official Node image; TypeScript runs natively (no compile step) | 353-375 MB | multi-stage: dependencies installed in `deps` with `--prod` for this one service only, the runtime stage gets `/app` and the sources; the pnpm store is a cache mount; sources owned by root and read-only for `node` |
| `web` | the React build served by Caddy, which also proxies `/api` to the gateway and serves `grafana.<domain>`; obtains TLS certificates | `caddy:2.11.9-alpine`: static files, reverse proxy and automatic HTTPS in one small binary | 103 MB | multi-stage: the Vite build in a Node stage, only `dist/` in the final image |
| `tools` | one-shot and helper jobs: `db-init` (bootstrap, migrations, reference and demo data, the grid of Warsaw), the OSRM and geocoder stand-ins of local and test stacks | `node:24.12.0-alpine` + `psql` and `bash` | 452 MB (was 1.75 GB) | production dependencies of `@heatmap/db-tools` and three services only; caches removed |

### One recipe for the Node services

The four services and the gateway are built from one Dockerfile with build arguments, not from
five copies of it. A deliberate choice:

- **The recipe is the same.** All five are Fastify applications on Node.js 24 in one pnpm
  workspace, with no compile step. Their Dockerfiles would match line for line except the
  service's directory and its port, which is exactly what the build arguments carry.
- **No copies to drift apart.** The Node version, the non-root user, read-only sources, the
  health check and the layer order are set in one place. A security update of the base image or
  a change to the health check cannot be applied to four services and forgotten for the fifth.
- **Still one image per service, isolated.** Each service gets its own image, tag, build cache
  and exposed port, and only its own production dependencies
  (`pnpm install --prod --filter "{./$SERVICE}..."`):

  | Image | `SERVICE` | `PORT` (`EXPOSE`) |
  | --- | --- | --- |
  | `identity` | `services/identity` | 3001 |
  | `transit-data` | `services/transit-data` | 3002 |
  | `accessibility` | `services/accessibility` | 3003 |
  | `places` | `services/places` | 3004 |
  | `gateway` | `apps/gateway` | 8080 |

  The arguments are given in one place per build path: the `build.args` of each service in
  [docker-compose.yml](../infra/compose/docker-compose.yml) (local stack, end-to-end stack,
  server) and the image matrix in [ci.yml](../.github/workflows/ci.yml) (GitHub Container
  Registry).
- **Common practice for monorepos.** A parameterised Dockerfile is the usual way to build several
  services of one workspace; images that differ in kind have their own files (`web`: Vite and
  Caddy; `tools`: `psql` and the job scripts).

A service that one day needs a different build (another runtime, native modules, a compile step)
gets its own Dockerfile then.

Third-party images (pinned):

| Image | Purpose |
| --- | --- |
| `postgis/postgis:16-3.7` | database, schema per service |
| `rabbitmq:4.3.7-management-alpine` | events between services |
| `redis:8.8.4-alpine` | rate limits, caches |
| `jaegertracing/jaeger:2.22.0` | traces |
| `ghcr.io/project-osrm/osrm-backend:v26.4.0` | car routing |
| monitoring images | `prom/prometheus:v3.16.0`, `grafana/grafana:13.2.6`, `grafana/loki:3.7.10`, `grafana/alloy:v1.22.0`, `prom/alertmanager:v0.35.0`, `prom/node-exporter:v1.13.1`, `ghcr.io/google/cadvisor:v0.61.1` |

## Containers

| Container | Role | Ports: outside (local) / inside | Volumes | Health check | Limits (memory, CPU) |
| --- | --- | --- | --- | --- | --- |
| `web` | entry point: static client, `/api` proxy, TLS | 8000 local, 80 and 443 on the VPS / 80, 443 | `caddydata`, `caddyconfig` (VPS: certificates) | `GET :2020/` (local-only listener) | 128 MB, 0.5 |
| `gateway` | routing, JWT check, rate limits, Swagger UI | 8080 local, none on the VPS / 8080 | none | `/health/ready` (Redis and every service) | 256 MB, 1 |
| `identity` | accounts, tokens | none / 3001 | none | `/health/ready` (database, broker) | 512 MB, 1 |
| `transit-data` | GTFS import, grid, artifacts, cities | none / 3002 | `transitstorage` | `/health/ready` | 1 GB, 1 |
| `accessibility` | RAPTOR + OSRM, maps | none / 3003 | none | `/health/ready` (database, broker, a timetable loaded) | 2 GB, 2 |
| `places` | geocoding, saved places, history | none / 3004 | none | `/health/ready` | 512 MB, 1 |
| `db-init` | one-shot: roles, migrations, reference and demo data | none | `transitstorage` | exits 0 when done (services wait for it) | 1 GB |
| `postgres` | PostGIS | 5432 local only / 5432 | `pgdata`, bootstrap SQL (read-only) | `pg_isready` over TCP | 4 GB, 2 |
| `rabbitmq` | broker | 5672 and 15672 local only / 5672 | `rabbitmqdata` | AMQP port open | 512 MB, 1 |
| `redis` | caches, rate limits (no persistence: rebuilt on start) | 6379 local only / 6379 | none | `redis-cli ping` | 256 MB, 0.5 |
| `jaeger` | traces | 16686, 4318 local only / 4318 | none (in memory) | `/status` | 1 GB, 0.5 |
| `osrm-waw` | car routing of Warsaw (profile `osrm`) | 5001 local only / 5000 | road data, read-only | (process) | 2 GB, 2 |
| `osrm-stub`, `geocoder-stub` | stand-ins for local and test stacks, never on the VPS | none / 5000, 2322 | none | `/health` | 256 MB, 0.5 |
| monitoring (7) | metrics, logs, alerts ([backend.md#monitoring](backend.md#monitoring)) | 127.0.0.1 only (9090, 3000, 9093) / internal | one data volume each | Prometheus, Grafana, Alertmanager: their ready endpoints | 64 MB - 512 MB, 0.5 |

The environment of each container is in the Compose file next to it (`environment:`); the
meaning of every variable is in [docs/06-runtime.md#configuration](../docs/06-runtime.md#configuration).

## Networks

| Network | Members | Purpose |
| --- | --- | --- |
| `edge` | web, gateway, grafana | the only way in: Caddy → gateway (and → Grafana) |
| `app` | gateway, the four services, Jaeger, OSRM, the stand-ins, Prometheus | HTTP between services, traces, scraping |
| `data` | PostgreSQL, RabbitMQ, Redis, db-init, the four services, the gateway (Redis) | data stores and their clients; **internal on the VPS**: no route to the internet |
| `monitoring` | Prometheus, Grafana, Loki, Alloy, Alertmanager, node-exporter, cAdvisor | the monitoring among itself |

So web cannot reach a database. The databases cannot reach the internet on the server. Only web
publishes ports on the VPS (80, 443; Docker would bypass the host firewall for any other port).
Locally every published port (PostgreSQL, RabbitMQ and its UI, Redis, Jaeger, OSRM, gateway, web)
is bound to `127.0.0.1` in the base file itself, so every way of starting the stack (`pnpm
full:up`, `pnpm infra:up`, `docker compose up`, the end-to-end stack) is safe by default: the
tools of the machine reach them, other devices on the same Wi-Fi or LAN do not (Redis has no
password, and Docker's rules sit in front of `ufw`). The overrides only remove ports, never open
them wider.

## Volumes

| Volume | Container: path | Holds |
| --- | --- | --- |
| `pgdata` | postgres: `/var/lib/postgresql/data` | the database |
| `rabbitmqdata` | rabbitmq: `/var/lib/rabbitmq` | queues and messages |
| `transitstorage` | transit-data, db-init: `/data/storage` | uploaded and downloaded GTFS archives, timetable artifacts |
| `caddydata`, `caddyconfig` | web: `/data`, `/config` (VPS) | TLS certificates and Caddy state |
| `prometheus-data`, `grafana-data`, `loki-data`, `alloy-data`, `alertmanager-data` | monitoring | history of metrics and logs, Grafana state, alert state |
| bind `infra/osrm/data/<city>` | osrm-`<city>`: `/data` (read-only) | road graph built by `infra/osrm/build.sh` |

Containers keep no state outside these volumes: removing and recreating them (every deployment
does) loses nothing.

## Environment variables

Two levels: the variables Compose reads from the env file (below), and the variables of each
service, which Compose builds from them (`DATABASE_URL`, `AMQP_URL`, ...).

**Compose level.** Every variable a Compose file reads is named in
[.env.example](../.env.example) with a comment: set to its local default, or commented out with
who sets it. Secrets are empty there. A unit test
([scripts/env-example.test.ts](../scripts/env-example.test.ts)) fails when a Compose file reads a
variable the example does not name.

| Variables | Default | Set by | Purpose |
| --- | --- | --- | --- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `heatmap`, `postgres`, – | `.env` | database and its superuser (bootstrap only) |
| `DB_PASSWORD_APP_ADMIN`, `DB_PASSWORD_SVC_*`, `DB_PASSWORD_REPORTING` | – | `.env` | passwords of the login roles (migrations, one role per service, reports) |
| `RABBITMQ_USER`, `RABBITMQ_PASSWORD` | `heatmap`, – | `.env` | broker account of the services |
| `JWT_PRIVATE_KEY`, `JWT_KEY_ID` | –, `local` | `.env` | Ed25519 key of identity for the access tokens |
| `ACCESS_TTL_S`, `REFRESH_TTL_S`, `COOKIE_SECURE` | 900, 2592000, `true` | `.env` | token lifetimes, `Secure` on the refresh cookie |
| `SEED_DEMO_PASSWORD` | random | `.env` | password of the demo accounts of the test seed |
| `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS`, `ALGO_VERSION`, `CAR_*` and the other service settings | see `.env.example` | `.env` | passed through to the services |
| `PG_PORT`, `AMQP_PORT`, `RABBITMQ_UI_PORT`, `REDIS_PORT`, `JAEGER_UI_PORT`, `OTLP_HTTP_PORT` | 5432, 5672, 15672, 6379, 16686, 4318 | `.env` | host ports of the infrastructure, 127.0.0.1 only |
| `WEB_PORT`, `GATEWAY_PORT` | 8000, 8080 | `.env` | host ports of the map and the gateway, 127.0.0.1 only |
| `OSRM_WAW_PORT`, `OSRM_VNO_PORT` | 5001, 5002 | `.env` | host ports of the own OSRM servers (profile `osrm`) |
| `PROMETHEUS_PORT`, `GRAFANA_PORT`, `ALERTMANAGER_PORT` | 9090, 3000, 9093 | `.env` | host ports of the monitoring (profile `monitoring`) |
| `CONTAINER_OSRM_URLS`, `CONTAINER_OSRM_DEFAULT_URL`, `CONTAINER_OSRM_*` | unset: the stand-in | `.env`, Terraform | real car routing for the containers |
| `CONTAINER_GEOCODER_URL`, `CONTAINER_GEOCODER_PROVIDER`, `CONTAINER_GEOCODER_MIN_INTERVAL_MS` | unset: the stand-in; `photon` | `.env`, Terraform | real geocoder for the containers |
| `GRAFANA_ADMIN_PASSWORD`, `ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`, `ALERT_DEADMAN_URL` | – | `.env`, Terraform | Grafana sign-in, alerts to Telegram, dead man's switch |
| `IMAGE_REGISTRY`, `IMAGE_TAG` | `heatmap`, `local` (built here) | CI deployment (`infra/deploy/deploy.sh`) | images from the registry, tagged with the commit |
| `SITE_ADDRESS`, `GRAFANA_SITE_ADDRESS`, `GRAFANA_ROOT_URL`, `GRAFANA_COOKIE_SECURE` | `:80`, `http://grafana.localhost`, `http://localhost:3000`, `false` | Terraform (`.env.vps`) | domains of the site and of Grafana; Caddy obtains their certificates |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (with `STORAGE_DRIVER`, `S3_BUCKET`) | unset: files on a volume | Terraform (`.env.vps`) | object storage of feeds, artifacts and backups |
| `E2E_WEB_PORT`, `RATE_LIMIT_WINDOW_S` | 8088, 60 | `scripts/e2e.sh` (`.e2e/.env`) | test web page; rate limit window of 10 s in the tests |
| `COMPOSE_PROJECT_NAME` | `heatmap` | Docker Compose | project name, a label of the logs |

**Per service.** Every variable with its default and meaning is in the table of
[docs/06-runtime.md#configuration](../docs/06-runtime.md#configuration). The main groups:

| Group | Variables |
| --- | --- |
| every service | `SERVICE_NAME`, `PORT`, `HOST`, `LOG_LEVEL`, `SHUTDOWN_TIMEOUT_MS`, `OTEL_EXPORTER_OTLP_ENDPOINT` |
| database, broker, cache | `DATABASE_URL`, `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `AMQP_URL`, `REDIS_URL` |
| identity | `JWT_PRIVATE_KEY`, `JWT_KEY_ID`, `ACCESS_TTL_S`, `REFRESH_TTL_S`, `COOKIE_SECURE` |
| transit-data | `STORAGE_PATH`, `DOWNLOAD_TIMEOUT_MS`, `MAX_DOWNLOAD_BYTES`, `BOUNDARY_SEARCH_URL`, `MAX_GRID_CELLS` |
| accessibility | `TRANSIT_URL`, `OSRM_URLS`, `OSRM_DEFAULT_URL`, `ALGO_VERSION`, `MAX_PARALLEL_CALCS` |
| places | `GEOCODER_PROVIDER`, `GEOCODER_URL`, `GEOCODER_MIN_INTERVAL_MS` |
| gateway | `IDENTITY_URL`, `TRANSIT_URL`, `ACCESSIBILITY_URL`, `PLACES_URL`, `WEB_ORIGIN`, `RATE_LIMIT_WINDOW_S` |
| web | `SITE_ADDRESS`, `GRAFANA_SITE_ADDRESS`, `GATEWAY_UPSTREAM` |
| images | `IMAGE_REGISTRY`, `IMAGE_TAG` (unset: local build) |

Every service validates its variables at start and stops with a clear message when one is
missing or wrong; nothing is hard-coded (addresses are service names, set by Compose).

## Health, limits, restarts, shutdown, logs

- **Health checks:**
  - every service has one in its image (`/health/ready`, which checks its own dependencies);
  - every other long-running container has one in the Compose file;
  - `depends_on` waits for `service_healthy`;
  - deployments wait with `docker compose up --wait`.
- **Limits:** memory (`mem_limit`) and CPU (`cpus`) for every container, from measured use with
  room for peaks ([Resources](#resources)).
- **Restarts:** `restart: unless-stopped` for every long-running container. A crashed service is
  restarted, and after a reboot of the server the stack comes back.
- **Graceful shutdown:** on SIGTERM a service stops accepting, finishes requests and message
  handlers, closes the database, broker and Redis connections and flushes traces
  (`packages/common`, `runServer`). Measured: about 210 ms, exit code 0. Node is PID 1 with
  signal handlers, so no extra init process is needed.
- **Logs:** JSON lines (pino) to stdout with `service`, `level`, `correlation_id`, `trace_id`.
  Docker keeps at most 3 × 10 MB per service. Loki collects them when monitoring is on.

## Build: layers, cache, clean-up

**Layer order:**
1. base image;
2. `corepack enable`;
3. manifests (`package.json`, `pnpm-lock.yaml`, workspace file);
4. `pnpm install`;
5. sources.

**Effect:** a code change rebuilds only the source layers, in seconds. A dependency change
rebuilds from the install. The base image is shared by all Node images.

**Caching:**
- the pnpm store is a BuildKit cache mount (`--mount=type=cache`), so packages are downloaded once
  per machine and never stored in an image;
- in CI, Buildx stores the layers in the GitHub Actions cache (`cache-to: type=gha`) per image.

**Clean-up:**
- `apk add --no-cache`;
- pnpm's caches removed in the same layer (`tools`);
- the build stages are thrown away (only `/app` or `dist/` are copied out);
- on the server, images unused for a week are pruned after each deployment by CI
  (`deploy.sh`), and a Terraform deployment prunes dangling images and build cache older than a
  week.

**Measured** ([evidence](../docs/evidence/containers.md#build-time)):

| Build | Time |
| --- | --- |
| a service without any cache | 149 s |
| a service, only sources changed | 3-7 s |
| `web` without any cache | 149 s |

## Security

- **No secrets in images:**
  - `.dockerignore` excludes `.env*` and local data;
  - passwords, keys and tokens come only from the environment at run time (the server's env file
    is written by Terraform, mode 600);
  - the images are built in CI from the repository, which holds no secrets.
- **Non-root users:**
  - `node` for the services, the gateway and the stand-ins;
  - `caddy` for web (Docker lets it bind 80 and 443 without privileges);
  - official images drop root before their server starts.
- **Root only in two one-shot jobs, each with a reason in the Compose file:**
  - `db-init` hands the storage volume to `node`;
  - `web-volumes` (VPS) hands the certificate volumes to `caddy`.
- **Privileged:** only cAdvisor. It reads the host's cgroups and devices to measure containers;
  it is in the optional profile, with read-only mounts, on the internal network only.
- **Default passwords:** none. Compose refuses to start without the passwords (`${VAR:?...}`), and
  Grafana without its admin password.
- **No `latest`:** every image has a fixed version, ours the commit.
- **Registry:** GitHub Container Registry of this repository; the images contain no secrets.

## Environments and override files

| File | Used for | What changes |
| --- | --- | --- |
| `docker-compose.yml` | development (`pnpm full:up`), base of all | profiles `infra`, `full`, `osrm`; ports published for development |
| `e2e.yml` | test stack (`pnpm e2e:up`, CI) | own project and volumes, database in memory, only the web port published |
| `vps.yml` | production (Terraform, CI/CD) | no published ports except 80/443, `data` internal, stand-ins never started, certificate volumes |
| `monitoring.yml` | optional monitoring, any environment | the `monitoring` profile |
| `debug.yml` | debugging (`pnpm debug:up`) | inspector on 127.0.0.1:9229, 9231-9234, debug log level |

## Monitoring and debugging

- **Metrics:**
  - every service serves Prometheus metrics at `/metrics`;
  - cAdvisor gives CPU and memory per container (Grafana "Server and containers");
  - node-exporter gives the server.
- **Central logs:** Loki through Alloy, searchable by correlation id.
- **Debugger:** `pnpm debug:up` starts the services with `--inspect`. Attach VS Code or
  chrome://inspect to 127.0.0.1:9229 (gateway), 9231 (identity), 9232 (transit-data), 9233
  (accessibility), 9234 (places).

## Resources

Measured at runtime, after the end-to-end tests ([evidence](../docs/evidence/containers.md#resources-at-runtime)):
the application stack uses **about 950 MB** (services 85-170 MB each, PostgreSQL 165 MB).

| Setup | Minimum | Comfortable |
| --- | --- | --- |
| Application only (stand-ins, local) | 2 vCPU, 4 GB RAM, 10 GB disk | 4 vCPU, 8 GB |
| Production with own OSRM for Warsaw (+ about 400 MB; building the data once needs several GB) | 4 vCPU, 8 GB RAM, 40 GB disk | |
| Production with monitoring (+ up to about 2 GB) | 4 vCPU, 8 GB RAM | 8 vCPU, 16 GB |

**Production server:**
- Hetzner `cx43`: 8 shared vCPU, 16 GB RAM, 160 GB disk, `ubuntu-16gb-nbg1-1` in Nuremberg;
- holds the application, own OSRM for Warsaw and the monitoring with room for peaks
  ([cloud.md#costs](cloud.md#costs)).

Times ([evidence](../docs/evidence/containers.md#start-and-stop)):

| What | Time |
| --- | --- |
| Cold start of the whole system from nothing, migrations included | 50 s |
| Restart until healthy | 21 s |
| Stop of a service | about 0.2 s |
