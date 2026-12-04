# Containers: measurements

Measured on 2026-12-04 on the development machine (8 CPU threads, 23 GB RAM, Docker 29.6.1),
with the images of commit `f178a06` plus the containerization changes of plan I.2. Used by
[specs/containerization.md](../../specs/containerization.md).

## Image sizes

| Image | Size | Before plan I.2 | Base |
| --- | --- | --- | --- |
| `heatmap/identity` | 354 MB | 354 MB | `node:24.12.0-alpine` |
| `heatmap/transit-data` | 368 MB | 368 MB | `node:24.12.0-alpine` |
| `heatmap/accessibility` | 366 MB | 366 MB | `node:24.12.0-alpine` |
| `heatmap/places` | 353 MB | 353 MB | `node:24.12.0-alpine` |
| `heatmap/gateway` | 375 MB | 375 MB | `node:24.12.0-alpine` |
| `heatmap/web` | 103 MB | 103 MB | `caddy:2.11.9-alpine` |
| `heatmap/tools` | **452 MB** | **1.75 GB** | `node:24.12.0-alpine` |

How `tools` went from 1.75 GB to 452 MB: it installed every development tool of the repository
(ESLint, Stryker, the diagram exporter with its browser, 1.19 GB) and kept pnpm's caches in
`/root/.cache` (320 MB). Now it installs only the production dependencies of the packages its jobs
run (`@heatmap/db-tools` and three services) and removes the caches in the same layer.

The Node base image alone is about 160 MB; each service adds its production dependencies
(OpenTelemetry, pg, Drizzle, Fastify, ...) and its sources.

## Build time

| Build | Time |
| --- | --- |
| `accessibility`, without any cache | 149 s |
| `accessibility`, sources changed, dependencies unchanged (only the runtime stage rebuilt) | 7 s; one run 177 s while the disk was busy exporting the 300 MB dependency layer |
| `accessibility`, nothing changed | 3 s |
| `web`, without any cache (includes the Vite production build) | 149 s |
| `tools`, without any cache | 103 s (189 s before the change) |
| All seven images and the start of the stack (`pnpm e2e:up`, layers partly cached) | 537 s |

With a real source change the copy of the dependencies is cached as well, so only the layers
with `src/` are rebuilt (seconds).

## Start and stop

| What | Time |
| --- | --- |
| Cold start of the whole system from nothing: empty database, migrations, reference and demo data, every container healthy (`docker compose up --wait`, end-to-end stack) | **50 s** |
| Restart of every container, until all are healthy again | 21 s |
| Stop of a service (`docker stop`: SIGTERM, requests and handlers finished, connections closed) | about 210 ms, exit code 0, last log line "stopped" (places, accessibility, gateway) |

## Resources at runtime

End-to-end stack right after the 16 end-to-end tests (`docker stats`):

| Container | Memory | Limit | CPU |
| --- | --- | --- | --- |
| accessibility | 166 MB | 2 GB | 12.5 % |
| postgres | 165 MB | 4 GB | 14.0 % |
| gateway | 106 MB | 256 MB | 0.7 % |
| transit-data | 103 MB | 1 GB | 1.7 % |
| rabbitmq | 91 MB | 512 MB | 1.2 % |
| identity | 87 MB | 512 MB | 2.6 % |
| places | 84 MB | 512 MB | 0.7 % |
| osrm-stub | 57 MB | 256 MB | 0.7 % |
| jaeger | 33 MB | 1 GB | 0.6 % |
| geocoder-stub | 27 MB | 256 MB | 0 % |
| web | 24 MB | 128 MB | 0 % |
| redis | 8 MB | 256 MB | 0.4 % |
| **Sum** | **about 950 MB** | | |

The development stack with the real timetable of Warsaw loaded showed the same order (90-120 MB
per service, Jaeger 300 MB after a day of traces).

## Users of the processes

Checked with `docker exec <container> id -un` and `docker top`:

- `node`: identity, transit-data, accessibility, places, gateway and both stand-ins;
- `caddy` (uid 10001): web;
- 10001: Jaeger;
- the databases' own unprivileged users: PostgreSQL, RabbitMQ and Redis (their entrypoints drop
  root before the server starts).
- Root only:
  - `db-init`, a one-shot job, for one `chown` of the storage volume;
  - `web-volumes` (VPS only), a one-shot job, for one `chown` of the certificate volumes.

## Debugger

`pnpm debug:up` (override `infra/compose/debug.yml`): the inspector of `places` on
127.0.0.1:9234 lists its target `main.ts`; without the override the port is closed.
