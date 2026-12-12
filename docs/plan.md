# Implementation plan

Work top to bottom. One step = one commit or pull request. Tick a step only when its "Done
when" holds and the `verify` skill passes. Phases 1 and 3–7 each end with a row update in
`docs/07-requirements-matrix.md`.

## Phase 0 — Repository foundation

- [x] 0.1 pnpm workspace, TypeScript strict base config, ESLint, Prettier, Vitest, `.editorconfig`, `.gitignore`, `.env.example`.
      Done when: `pnpm install && pnpm lint && pnpm typecheck && pnpm test` pass on an empty workspace.
- [x] 0.2 `infra/compose/docker-compose.yml` with profile `infra`: postgres (PostGIS), rabbitmq, redis, jaeger. Bootstrap SQL runs on first start; `scripts/db-set-passwords.sh` sets role passwords from `.env`.
      Done when: `docker compose --profile infra up -d` is healthy and `psql` as `svc_identity` connects while `SELECT 1 FROM transit.cities` is denied.
- [x] 0.3 node-pg-migrate per service (`--schema`, `--migrations-schema`, SQL files, connection as `app_admin`); root scripts `db:migrate`, `db:seed`, `db:smoke`, `db:dict`.
      Done when: on a fresh database the four scripts run in order and the smoke test prints `SMOKE TEST PASSED`.
- [x] 0.4 GitHub Actions: lint, typecheck, unit tests, database job (bootstrap, up/down/up, seeds, smoke, dictionary diff).
      Done when: the workflow is green on a pull request.

## Phase 1 — Database deliverables (task "Database")

- [x] 1.1 Migration `0002_column_comments.sql` in each service: `COMMENT ON COLUMN` for every column that has none. Regenerate the dictionary.
      Done when: the dictionary has no empty Description cell.
- [x] 1.2 `fixtures/gtfs/testville/` synthetic feed with the edge cases listed in `docs/03-database.md#test-data-phase-1`, plus a README with a hand-drawn network and expected travel times.
- [x] 1.3 `db/seed/test/`: script that loads testville through staging and the procedures, then demo users (Argon2id hashes generated at seed time), saved places, calculations covering every legend class, expired rows.
      Done when: `pnpm db:seed:test` is repeatable on a fresh database and leaves an active feed for city `waw`.
- [x] 1.4 `docs/db/query-plans.md`: `EXPLAIN (ANALYZE, BUFFERS)` for sign-in by email, nearest stops of a cell, timetable export for a date, cache lookup, history page, outbox poll. Adjust indexes if a plan shows a sequential scan on a large table.
- [x] 1.5 Export the logical schema and ER diagrams to PNG/SVG in `docs/db/img/` for the thesis text.
- [x] 1.6 Backup and restore note in `docs/db/operations.md` (`pg_dump` per schema, restore order, role recreation).

## Phase 2 — Shared platform and contracts

- [x] 2.1 Write `contracts/openapi/*.yaml` and `contracts/asyncapi/heatmap-events.yaml` from `docs/04-contracts.md`; lint job; `contracts:gen` produces types in `packages/contracts`.
- [x] 2.2 `packages/common`: config loader, logger with correlation, OpenTelemetry bootstrap, Fastify server factory (health routes, problem+json errors, request logging, graceful shutdown), database pool factory (refuses to start if the role is a superuser), resilient HTTP client.
      Done when: a sample service started from the factory answers health checks, logs a `correlation_id` taken from the header, and shows a trace in Jaeger.
- [x] 2.3 `packages/common/messaging`: publisher with outbox loop, consumer with inbox table, envelope validation, correlation and trace propagation, DLQ topology.
      Done when: an integration test proves at-least-once delivery, that a duplicate is skipped, and that a poison message lands in the DLQ.
- [x] 2.4 Service template (`service-checklist` skill) including Dockerfile (multi-stage, non-root user).

## Phase 3 — identity service

- [x] 3.1 Register, login, refresh with rotation and reuse detection, logout; Argon2id; JWKS endpoint.
- [x] 3.2 Profile read/update, password change, account deletion through `identity.anonymize_user`; outbox publishing of `identity.user.deleted.v1`.
- [x] 3.3 Login audit events (`login_succeeded`, `login_failed`) and a lockout or delay after repeated failures.
      Done when: integration tests cover the happy paths, duplicate email, wrong password, expired and reused refresh token, deletion; no response or log contains a password or hash.

## Phase 4 — gateway

- [x] 4.1 Route table, proxying, correlation id, CORS, security headers, aggregated readiness.
- [x] 4.2 JWT verification through JWKS, access levels, identity headers set and incoming ones stripped.
- [x] 4.3 Redis rate limits per route group; per-upstream timeout and circuit breaker.
      Done when: integration tests show 401 without a token on a user route, 403 for a user on an admin route, 429 after the limit with `Retry-After`, a spoofed `X-User-Id` ignored, and 503 when an upstream is down.

## Phase 5 — transit-data service

- [x] 5.1 Cities and coverage endpoints; grid generation command (h3-js) with real city boundaries.
- [x] 5.2 Import pipeline: download, hash, raw storage, COPY to staging, promote, transfers, hex access; status and errors visible through the admin API.
- [x] 5.3 Activation endpoint and `transit.feed.activated.v1`.
- [x] 5.4 Internal API: active feed, timetable artifact per date (pattern building, non-overtaking split), hex access.
- [ ] 5.5 Import of the real Warsaw and Vilnius feeds; record timings and row counts in `docs/evidence/import.md`.
      Vilnius done (2026-11-15); Warsaw later.
      Done when: testville imports in the integration test with the expected row counts; a second import of the same zip is a no-op; a corrupted feed ends as `failed` with nothing left in core tables.

## Phase 6 — accessibility service

- [x] 6.1 RAPTOR as a pure library with unit tests from the testville expectations.
- [x] 6.2 Timetable loader: start-up load, event consumer, atomic swap, snapshot rows, readiness.
- [x] 6.3 OSRM client (chunking, parallelism, policies) and `infra/osrm/build.sh`; stub OSRM for tests.
- [x] 6.4 `POST /calculations`, status and results endpoints, cache and single flight, bulkhead, purge timer, legend endpoint, outbox event.
- [ ] 6.5 Measure Warsaw: p95 uncached and cached; write the numbers to `docs/evidence/performance.md`. If the target is missed, profile before changing the design.
      Done when: the API matches the OpenAPI file in contract tests, parallel identical requests compute once, and results for testville equal the hand-computed table.
      6.5 postponed (2026-11-15) until the Warsaw feed is imported; RAPTOR alone: p95 1.4 ms per query on the Vilnius timetable.

## Phase 7 — places service

- [x] 7.1 Geocoder interface with a Photon/Nominatim implementation, throttling, cache, city bounding box filter.
- [x] 7.2 Saved places CRUD with ownership checks and the 20-place rule surfaced as a 409.
- [x] 7.3 Consumers: history from `accessibility.calculation.completed.v1`, erasure from `identity.user.deleted.v1`.
      Done when: deleting an account in identity removes the user's places and history within seconds in the end-to-end test.

## Phase 8 — web frontend

- [x] 8.1 Map page: city switch, address search, heatmap layer, legend, cell popup, zoom aggregation, loading and error states, OSM attribution.
- [x] 8.2 Accounts: register, sign in, saved places, history, delete account.
- [x] 8.3 Admin page: feed versions, import, activate.
- [x] 8.4 Responsive layout for phones.

## Phase 8A — Front-end architecture (task "Front-End")

Brings `apps/web` up to the front-end grading requirements (`docs/07-requirements-matrix.md#front-end-minimum`).
Decisions (2026-11-23): own component kit instead of a UI library; for the maximum, direction 1
(advanced architecture: feature modules, lazy routes) and direction 3 (performance) in full,
direction 4 (advanced UI/UX) as a reserve. Libraries: React Router, TanStack Query, Zustand,
Testing Library.

- [x] 8A.1 Routing and pages: React Router with `/` (map), `/places`, `/history`, `/account`, `/admin` (admin only), `/sign-in`, not-found page; `App.tsx` split into `pages/` and a layout component (`AppShell`); shared map links (`?city=&lat=&lon=`) keep working.
      Done when: every route renders by its URL and through the navigation, browser back/forward work, an unknown URL shows the 404 page, `/admin` as a non-admin shows the 403 page; e2e suite green.
- [x] 8A.1b Home page and city routes (concept change, 2026-11-23): `/` is a home page with the site menu and the cities of this instance as floating buttons in the centre (search to filter them; any number of cities, built from `GET /cities`, none hard-coded); every city has its route `/cities/:code` with the map workspace (start address, departure, status, legend, map); the city switch in the side panel is replaced by a link back to all cities. Places and history stay common pages with a city filter; "show on map" opens `/cities/<code>?lat=..&lon=..`. Two layouts: the site layout (menu + content: home, sign-in, places, history, account, admin, 404) and the city layout (panel + map). Old links `/?city=..&lat=..` redirect to the city route.
      Done when: the home page lists every city from the API and filters them by name; `/cities/<code>` opens that city, an unknown code shows a not-found message; places and history filter by city and open the city route; e2e suite green.
      Found here and fixed in identity (2026-11-23): reloading a page while it refreshed the access token presented the just-rotated refresh token again and reuse detection revoked every session of the user. Now the previous token is accepted once within `REFRESH_REUSE_GRACE_S` (30 s) while its successor is unused.
- [x] 8A.2 Structure and state: folders `app/` (router, providers), `pages/`, `features/` (map, places, history, auth, admin), `shared/ui`, `shared/api`, `models/`, `styles/`; server data (cities, legend, places, history, admin) through TanStack Query; client global state (session, theme, notifications) in Zustand stores, keeping one-at-a-time token refresh (Web Lock).
      Done when: no component calls `fetch` or the API client directly except through `shared/api` and query hooks; the session tests still pass; lint rule or test guards the layer boundaries.
- [x] 8A.3 Own component kit in `shared/ui`: Button, TextField, Select, Checkbox, Card, Badge, Tabs, Table, Skeleton, Toast, Dialog, with CSS per component and design tokens (colours, spacing, radii, typography) as CSS variables; existing screens rebuilt from it.
      Done when: screens use kit components instead of repeated markup; no inline styles except the documented ones (legend swatch colour from the API, map cursor through MapLibre).
- [x] 8A.4 Error handling and loading: error boundary for the app and per route; toast notifications; explicit handling of 401 (sign in again), 403 (forbidden page), 404 (not-found page or message), 5xx (toast with the reference id); skeletons for every async load; central logger (console, with correlation id, level by environment).
      Done when: a thrown render error shows the fallback instead of a blank page; each of 401/403/404/500 has a test; no async view without a loading state.
- [x] 8A.5 Forms and lists: field-level validation with messages (sign-in and registration, save and rename place, profile, feed import); sorting and filtering of saved places (name, date, city) and sorting of feed versions.
      Done when: invalid input shows a message at the field and is not sent; sort and filter state survive navigation.
- [x] 8A.6 Component tests: Vitest + Testing Library (jsdom) for the auth form (validation, server error), the places list (sort, filter, delete), the error boundary, the router guards (404, admin-only); one e2e scenario for navigation between routes.
      Done when: at least 4 component test files pass in CI next to the existing unit and e2e tests.
- [x] 8A.7 Documentation `specs/frontend.md`: architecture diagram (modules, components, routes, state), approach (component-based, feature modules, server state vs client state), API used by the client (schemas, methods, request/response examples, from the contracts), user flows / navigation diagram, tech stack justification (React, Vite, React Router, TanStack Query, Zustand, own kit, MapLibre), justified exceptions (inline styles).
      Done when: every required documentation section exists and links to the code; the requirements matrix front-end rows point to it.
- [x] 8A.8 Direction 1, advanced architecture: feature modules with public entry points (`features/*/index.ts`) and no cross-feature imports except through them; lazy-loaded routes (`React.lazy` + `Suspense` with skeletons).
      Done when: an ESLint import rule enforces the module boundaries; the production build has one chunk per lazy route.
- [x] 8A.9 Direction 3, performance: code splitting (map engine, admin and account loaded on demand), hexagon polygons and zoom merging in a Web Worker, memoisation of expensive components and selectors, bundle analysis report, Lighthouse >= 90 on desktop and mobile.
      Done when: the initial JavaScript of the sign-in and places routes does not include MapLibre; the map stays responsive while 5 000 cells are prepared; bundle report and Lighthouse results (desktop and mobile) are in `docs/evidence/frontend-performance.md`.
- [x] 8A.10 Reserve, direction 4 (only if time allows): dark/light theme (tokens and basemap), accessibility (keyboard navigation in suggestions and lists, focus management on route change, contrast check, axe check in Playwright), a chart of the class distribution of the current map.

## Phase T — Automated tests (separate module, task "Auto Tests")

Independent of the front-end module (phase 8A). Scope: gateway, services, shared packages, and the
suite as a whole (integration, cross-service, end-to-end). The UI clause ("if the application
includes a frontend") is met by the component and Playwright tests of 8A; more web tests are optional (T.9).

Baseline measured on 2026-11-24 (Vitest v8 coverage, unit + integration, all source files counted,
generated code and test support excluded). Back end (gateway, services, `packages/common`,
`packages/contracts`): lines about 87.6 %, branches 74.3 %, functions 88 %. For information, with
`apps/web`: 76.2 / 66.5 / 71.0 %; `apps/web` alone: 54.5 / 56.2 / 49.7 %. 251 tests in 57 files,
16 end-to-end tests.

- [x] T.1 Stability: (a) `MapPage` rewrites the query after the user already left for `/sign-in`, so `?next=` is lost (reproduced: `/sign-in?next=%2Fcities%2Fwaw` becomes `/sign-in?time=08%3A00`); (b) `loader.itest.ts` "switches to a newly activated feed atomically"; (c) `grid.test.ts` "covers Vilnius" times out (5 s) under load; (d) the e2e helper `register` returns before the registration is answered.
      Done when: each cause is found and fixed with a regression test (a) or a deterministic wait; unit and integration suites pass 10 times and the e2e suite 5 times in a row without retries; the known-flaky notes in 9.1 are gone.
- [x] T.2 Coverage: `@vitest/coverage-v8`, `pnpm test:cov` (unit + integration in one report: text, HTML, lcov), explicit include/exclude list with reasons, back end and web reported separately, thresholds on the back end (first at the baseline).
      Done when: one command prints the numbers and writes the report; a drop below a threshold fails the command.
- [x] T.3 Edge cases in services: branches of transit-data (import, download, storage, artifacts) and accessibility (request validation, calculation errors); unit tests of pure logic now covered only through integration tests (token domain, stored-places rules, geocoder response mapping, proxy and upstream).
      Done when: every back-end workspace at least 80 % lines and 70 % branches; back end overall at least 88 % lines, 78 % branches; thresholds raised to that.
- [x] T.4 CI quality gates: coverage job with thresholds and the HTML report as artifact, JUnit results and a summary table in the run, CI also on pushes to `develop`, Playwright flaky results reported as failures (`failOnFlakyTests`), CI badge in the README.
      Done when: a pull request with lower coverage or a failing test is red; a green run of every job is linked in `docs/evidence/tests.md` (the link is added after the next push).
- [x] T.5 Test design techniques: property-based tests (fast-check) for RAPTOR against a brute-force oracle, the ratio and legend classification and the GTFS time parsing; mutation testing (Stryker) on the RAPTOR, ratio/legend, password and token modules.
      Done when: properties run in CI; mutation score at least 70 % on the chosen modules, surviving mutants reviewed in `docs/evidence/tests.md`.
- [x] T.6 Migration and asynchronous workflow tests: up/down/up of every service as an integration test that also keeps existing rows; one cross-service flow import -> activation event -> new timetable -> calculation -> history.
      Done when: both run in the integration job.
- [x] T.7 Load and stress: k6 scenarios for `POST /calculations` (cached, uncached), geocoding and sign-in, with thresholds (this is step 9.4, done here).
      Changed 2026-11-24 (user): no thresholds on speed, behaviour only, so tests do not depend on the machine.
      Done when: results and the rate-limit demonstration are in `docs/evidence/load.md`; a short smoke run of the scripts works in CI.
- [x] T.8 Documentation `specs/testing.md`: strategy and pyramid, tools and why, how to run locally, naming and directories, coverage numbers with screenshot, known gaps with reasons, test doubles used and why, defects found by tests, recommendations; a separate "Auto Tests" section in the requirements matrix.
      Done when: every required section exists and links to the code and evidence.
- [ ] T.9 Optional, web tests: admin, account, save-place form, history, map state, `MapView` with a MapLibre test double.
      Done when: `apps/web` at least 70 % lines.

## Phase 9 — Hardening and evidence

- [x] 9.1 Compose profile `full`; Playwright end-to-end suite.
      Known issue (to fix before running more than one accessibility instance): on start-up `failInterrupted` marks every `running` calculation failed, including those of another live instance, whose result then fails with "already failed" (500). Found 2026-11-15.
- [ ] 9.2 Failure drills, each with a short note in `docs/evidence/resilience.md`: OSRM stopped (breaker opens, cached maps still served), RabbitMQ stopped (outbox drains after restart), geocoder timeout (cache fallback), poison message (DLQ).
- [ ] 9.3 Trace screenshot and cross-service log excerpt for one calculation in `docs/evidence/`.
- [x] 9.4 k6 load test; rate-limit demonstration. (Done in T.7.)
- [ ] 9.5 Security pass: dependency audit, headers, secrets scan, no personal data in logs.

## Phase B — Back end (task "Backend")

Checked against the requirements on 2026-12-01. Already met: Fastify, PostgreSQL, layered services,
OpenAPI for every service, global error handler (RFC 9457 problems), structured logs with
correlation id, production at https://dasiah.app, back-end coverage 91.9 %, Argon2id, input
validation from the contracts, REST routes, secrets only in environment variables, microservices,
RabbitMQ, tracing (Jaeger). Open points below; minimum first.

- [x] B.1 Data access with Drizzle ORM (decision 2026-12-01): table definitions in each service mirror the SQL migrations, which stay the source of the schema; every query in `repositories/`, through Drizzle (procedures and PostGIS functions called from there); Kysely removed. Decision D2 updated.
      Done when: no SQL outside `repositories/`; a test fails when a Drizzle table differs from the database; all suites green.
- [x] B.2 Code quality: role names and other repeated literals as constants; city time zones from the city data instead of a table in code; shared start-up code of the five `main.ts`; SOLID with examples from the code.
      Done when: no `'admin'` literal outside one module; `specs/backend.md#solid` points to the code.
- [x] B.3 Dependencies: `pnpm audit` without critical or high findings (overrides or upgrades for cross-spawn, glob, minimatch, qs); audit in CI.
      Done when: `pnpm audit --audit-level=high` passes in CI.
- [x] B.4 API documentation viewable in the browser: Swagger UI of the gateway contract on dasiah.app.
      Done when: `https://dasiah.app/api/docs` shows every public operation with examples.
- [ ] B.5 Cities added by the admin (decision 2026-12-01, replaces "Vilnius with its own OSRM"): the admin finds a city by name (administrative boundary from OpenStreetMap Nominatim, shown on a map), confirms code, name and time zone; transit-data stores the city and builds its grid; the admin adds the city's GTFS feed source, imports and activates as before. Car routing per city in accessibility: an OSRM address set by the admin, else one from the configuration, else the public demo server (`OSRM_DEFAULT_URL`); accessibility serves every enabled city of transit-data instead of a fixed `CITIES` list. Vilnius leaves the reference data (disabled in production); only Warsaw is preset. No stand-ins on the server.
      Done when: on dasiah.app an admin adds a city by name, imports its feed and a map of it is computed with real car routing; `docker ps` on the server shows no stub.
- [x] B.6 Caching in Redis for a few hot answers: cities and legend, geocoder answers, results of maps; time limits and invalidation on feed activation.
      Done when: an integration test shows a hit and the invalidation; hits are counted in the metrics.
- [ ] B.6a Monitoring is optional (decision 2026-12-01): Prometheus, Grafana, Loki, the log collector, node-exporter, cAdvisor and Alertmanager form one Compose profile `monitoring`, off by default locally and on a VPS (Terraform variable `monitoring = false`); on dasiah.app it is switched on. The services run unchanged without it: `/metrics` stays (internal, cheap), logs still go to stdout; Telegram and external-check settings are needed only when the profile is on.
      Done when: the stack starts and all tests pass with the profile off; switching it on and off on the VPS is one variable and `terraform apply`.
- [ ] B.7 Metrics, kept simple (decision 2026-12-01): one shared module in `packages/common` gives every service `/metrics` inside the network (requests by route and status, latency, errors, memory, calculations, cache hits); Prometheus scrapes the services, node-exporter (CPU, memory, disk of the server) and cAdvisor (containers). Grafana with two dashboards provisioned from the repository (overview of the services, server and containers), on `grafana.dasiah.app` with a login; Prometheus and Alertmanager not public.
      Done when: the dashboards on the server show live data of every service, the server and the containers.
- [x] B.8 Central logs: the JSON logs of every container go to Loki (labels: service, level; correlation id as a field); search and filter in Grafana.
      Done when: one request is found across all services by its correlation id in Grafana.
- [ ] B.9 Alerting to Telegram: Alertmanager with four rules (a service unavailable, error rate of 5xx, disk almost full, little free memory), waiting a few minutes before firing, grouped, with a message when resolved. Outside the server: an external uptime monitor checks `https://dasiah.app/health` and reports to Telegram itself (a dead server is noticed too), and a dead man's switch (an always-firing alert sent to an external check such as healthchecks.io) reports a broken monitoring stack. Both external accounts are set up by the owner.
      Done when: a stopped service gives a message and a resolved one; a stopped server is reported by the uptime monitor; a stopped Alertmanager is reported by the external check.
- [ ] B.10 CI/CD with automatic deployment (decision 2026-12-01): images built in GitHub Actions and pushed to GitHub Container Registry, tagged with the commit; after every check passed on `main` (lint, types, tests, coverage of at least 80 % on the back end, audit, code quality gate) the pipeline deploys to the VPS over SSH (a key only for deployment, in GitHub secrets), runs migrations, waits for health and rolls back to the previous tag on failure; server secrets stay on the server.
      Done when: a merge into `main` deploys by itself; a failing check stops the deployment; a broken image is rolled back.
- [ ] B.5b Finer grid (decision 2026-12-07): every city computed at H3 resolution 10 (edge about 76 m, about 0.015 km²; Warsaw about 37 000 cells instead of 5 333), the default for new cities too; grids rebuilt on deployment from the stored boundary; old maps not reused (`ALGO_VERSION` 3); the map shows resolution 10 when zoomed in; time limits for maps through the public OSRM (about 75 requests at one per second).
      Done when: a map of Warsaw has about 37 000 cells and the closest zoom shows resolution 10; a city on the public OSRM gets its map within the limits; every test passes.
- [x] B.5c Access stops by mode (decision 2026-12-07): a cell reaches every stop within the walking radius of the fastest mode serving it (metro and rail 1 000 m, tram 700 m, bus and trolleybus 500 m; reference data `route_types.walk_radius_m`) plus its 5 nearest stops within 1.5 km, instead of only the 5 nearest (hubs with many stop poles lost their metro and day lines); access rebuilt for the loaded feeds by the migration; `ALGO_VERSION` 4.
      Done when: the cell of Dworzec Centralny reaches the metro Centrum and the day lines; the class distribution of a map from there is compared before and after; every test passes.
- [x] B.5d Frequency-based trips (decision 2026-12-08): `frequencies.txt` is imported and expanded into real trips (the Warsaw metro was given only there and ran from 00:00 to 00:39 in the maps); the feeds are imported again after the deployment.
      Done when: the metro of Warsaw runs all day in the imported feed; a map from Dworzec Centralny reaches Kabaty in about the metro time; every test passes.
- [x] B.5e Realistic car time (decision 2026-12-08): OSRM free-flow times are multiplied by a traffic factor of the departure hour (`CAR_TRAFFIC`, default from the TomTom Traffic Index of Warsaw 2025) and 5 minutes for parking and walking are added (`CAR_OVERHEAD_S`); `ALGO_VERSION` 5.
      Done when: a map from Dworzec Centralny at 08:00 shows metro areas about as fast as the car; the same map at 23:00 keeps free-flow car times; the class distribution is compared before and after; every test passes.
- [ ] B.5f Legend thresholds (decision 2026-12-08): dark green only where transit beats the car; classes below 1.0, 1.0-1.3, 1.3-1.7, 1.7-2.5, 2.5 and more (were 1.2 / 1.6 / 2 / 3, under which most of a daytime map was dark green); cached legends and results in Redis and in the browser follow the change.
      Done when: on dasiah.app the maps from Dworzec Centralny at 08:00, 12:00 and 23:00 spread over the classes as estimated (08:00 mostly good and fair, 23:00 mostly poor); a map opened before the deployment shows the new classes; every test passes.
- [ ] B.5g Gradient view (decision 2026-12-12): the same results shown as a smooth heatmap (ratio interpolated in a Web Worker, continuous colour scale through the legend colours), switchable with the hexagons in the legend; the view is kept in the URL; a click still shows the cell's times.
      Done when: on dasiah.app the map switches between hexagons and gradient without recomputing; the gradient keeps the class colours inside each class; the page stays responsive (the image is built in a worker); every test passes.
- [ ] B.11 Code quality analysis: SonarQube Cloud (free for public repositories, sign-in with GitHub) as a gate in CI.
      Done when: the quality gate is green and required for the deployment.
- [ ] B.12 Documentation `specs/backend.md`: how to run, where each criterion is implemented, architecture and layers, SOLID, API, errors and status codes, logging, monitoring, deployment, security; requirements matrix.
      Done when: every requirement links to code and evidence.

## Phase D — Deployment to a VPS (Terraform)

Target: an existing VPS and an own domain, `infra/terraform/vps`. Decided 2026-11-24.

- [ ] D.1 Make the module safe (demo accounts stay for now, decision 2026-11-24): own OSRM without published ports (Docker bypasses ufw); every container restarts after a reboot (before, the databases and OSRM did not); memory limit for Jaeger traces; swap file; clean-up of old images; Ubuntu 26.04.
      Done when: from outside only 22, 80 and 443 answer; the stack comes back after a reboot of a test machine.
- [ ] D.2 Prepare: DNS A record, SSH key without a passphrase, `develop` merged into `main` with a green CI run, `terraform.tfvars`.
      Done when: the domain resolves to the VPS and `ssh` with the key works.
- [ ] D.3 First deployment with stand-ins for OSRM and the geocoder.
      Done when: `https://<domain>/health` is ok with a valid certificate, sign-in survives a reload, a second `terraform apply` changes nothing.
- [ ] D.4 Real data: import and activate Warsaw and Vilnius in the admin view; public geocoder.
      Done when: a map of each city covers the city; an address is found.
- [ ] D.5 Own OSRM for Warsaw (then Vilnius): data built on the server, memory measured.
      Done when: a map uses real driving times; memory and times are in `docs/evidence/deployment.md`.
- [ ] D.6 Operation: nightly backup with a copy off the server and one tested restore; monthly feed import (Warsaw is valid for one month); uptime check.
      Done when: a restore into an empty database is demonstrated; the reminder or job for the import exists.
- [ ] D.7 Update and rollback: redeploy a new commit, then the previous one; notes in `specs/microservices.md`.
      Done when: both are demonstrated without data loss.

## Phase I — Infrastructure modules: CI/CD, Containerization, Cloud (tasks "CI/CD", "Containerization", "Cloud")

Decided 2026-12-04: the back-end module waits (B.11-B.12); the cloud is the existing Hetzner Cloud
VPS extended with Hetzner's managed services (replaces the AWS target of the former phase 10).
Each module gets one document in `specs/` that answers every criterion and points to the code.

- [ ] I.1 CI/CD complete: dependency cache (pnpm store) in every job; test counts and linter results on the run's summary page; `specs/cicd.md` (pipeline diagram, tool, stages and why, artifacts, environments dev/test/production, security, quality, the chosen maximum directions).
      Done when: a CI run shows the cache hit and the test counts; every criterion of the task has a section or a row with a link.
- [x] I.2 Containerization complete: isolated Compose networks (edge, application, data, monitoring); `EXPOSE` in every image; resource limits and restart policies for every container; non-root users where possible and a written reason where not (Caddy on 80/443, cAdvisor privileged, db-init); measurements (image sizes, build time, cold start, resource use) in `docs/evidence/containers.md`; `specs/containerization.md` (images, containers, ports, volumes, variables, health checks, diagram, resources).
      Done when: the stack starts and every test passes with the networks; every image and container is described.
- [ ] I.3 Cloud on Hetzner: Terraform with the `hcloud` provider for a Cloud Firewall (22, 80, 443) on the server; Hetzner Object Storage (S3) for the raw GTFS feeds and timetable artifacts (transit-data storage driver `s3`) and the nightly database backups; credentials only as Terraform variables and in the server's protected env file; a restart test; `specs/cloud.md` (architecture, resources, reproduction, security and least privilege, costs, evidence).
      Done when: the feeds and backups are in the bucket, the firewall is managed by Terraform, the site survives a server restart, and `specs/cloud.md` answers every criterion.

## Phase 10 — Cloud deployment (superseded by phase I on 2026-12-04)

Meanwhile a provider-agnostic single-VPS deployment exists (`infra/terraform/vps`, Compose profile
`full` behind Caddy); the AWS steps below remain the target.

- [ ] 10.1 Production Compose override, Caddy, image publishing in CI.
- [ ] 10.2 EC2, S3, parameters; deploy job with migration step and health-gated rollback.
- [ ] 10.3 Backup job and one tested restore.
- [ ] 10.4 Final pass over `docs/07-requirements-matrix.md`: every row `ready` with a link to evidence.
