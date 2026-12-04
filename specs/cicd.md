# CI/CD

The pipeline of DASIAH: every change is linted, built and tested automatically; a merge into
`main` that passes everything is packaged as Docker images, published, deployed to
https://dasiah.app and checked, with an automatic rollback on failure.

- **Pipeline:** [.github/workflows/ci.yml](../.github/workflows/ci.yml) (GitHub Actions).
- **Runs:** the repository's **Actions** tab on GitHub; every run has a summary page with the
  test counts, linter results and coverage.
- **Deploy script on the server:** [infra/deploy/deploy.sh](../infra/deploy/deploy.sh).
- **Server and its environment:** Terraform, [infra/terraform/vps](../infra/terraform/vps), see
  [microservices.md](microservices.md#c-terraform-on-a-vps-production).

## Contents

- [Where each criterion is met](#where-each-criterion-is-met)
- [Pipeline](#pipeline)
- [Tool](#tool)
- [Stages: what is automated and why](#stages-what-is-automated-and-why)
- [Artifacts](#artifacts)
- [Environments](#environments)
- [Quality and errors](#quality-and-errors)
- [Security](#security)
- [Advanced directions](#advanced-directions)
- [One-time setup](#one-time-setup)

## Where each criterion is met

**Minimum**

| Criterion | Where |
| --- | --- |
| Pipeline diagram (build → tests → artifacts → deploy) | [Pipeline](#pipeline) |
| Tool described | [Tool](#tool): GitHub Actions |
| What is automated and why, each stage | [Stages](#stages-what-is-automated-and-why) |
| List of artifacts | [Artifacts](#artifacts) |
| Environments dev / test / production | [Environments](#environments) |
| CI, at least 3 stages: code checks (lint, format), build, tests | jobs `lint` (ESLint, Prettier), `check` (typecheck, unit tests, web build), `integration`, `contracts`, `database`, `e2e`, `monitoring` |
| CD, at least one kind | job `deploy`: Docker Compose on a self-hosted server over SSH, images from a registry |
| Starts automatically on push, on pull request, manually | `on: push / pull_request / workflow_dispatch` ([Stages](#triggers)) |
| Dependency cache | [.github/actions/setup](../.github/actions/setup/action.yml): pnpm store keyed by `pnpm-lock.yaml`; Docker layers in the GitHub Actions cache (`cache-from/to: type=gha`) |
| Artifacts produced | Docker images in GitHub Container Registry; coverage, JUnit, e2e and mutation reports ([Artifacts](#artifacts)) |
| A form of deployment | Docker Compose on the VPS (self-hosted server) |
| Fails on build or test errors | every step exits non-zero on error; `images` needs every check; `deploy` needs `images` |
| Clear logs, reports with test counts and linter results | step names; summary page: test counts (unit, integration, e2e), ESLint results, coverage ([scripts/ci-summary.ts](../scripts/ci-summary.ts)) |
| Deployment errors: no deploy after a failed build; started successfully checked | job dependencies; `docker compose up --wait` (health checks), `curl https://dasiah.app/health`; rollback on failure |
| Secrets in secure storage, none in code or YAML | GitHub Secrets ([Security](#security)); the server's secrets only on the server |
| Static security analysis | `pnpm deps:audit` (pnpm audit, high and critical fail) in job `lint` |

**Restrictions:** no manual upload (images are pushed by the pipeline), no secrets in the
repository, many jobs instead of one command, tests in four jobs, this document, deployment
fully automated.

**Maximum: four directions** (two needed), see [Advanced directions](#advanced-directions):

| Direction | What exists |
| --- | --- |
| 1. Advanced CD | rollback mechanism, automatic database migration in CD |
| 2. Containerization | multi-stage Docker builds, Docker Compose with 13 services (+7 monitoring) |
| 3. Observability | Prometheus, Grafana, Loki; images tagged with the commit; pipeline result to Telegram |
| 4. Quality gates | coverage thresholds above 70 %, mutation score (break at 85 %), `main` protected by a branch rule |
| 5. Infrastructure as Code | Terraform creates and configures the server, versioned in Git |

## Pipeline

```mermaid
flowchart LR
  subgraph triggers[Triggers]
    pr[pull request]
    main[push to main]
    dev[push to develop]
    manual[manual run]
  end

  subgraph ci[CI: checks, in parallel]
    lint[lint: ESLint, Prettier,<br/>dependency audit]
    check[check: types,<br/>unit tests, web build]
    int[integration: unit + integration<br/>tests, coverage gate]
    con[contracts: OpenAPI and<br/>AsyncAPI, generated code]
    db[database: migrations up/down/up,<br/>seeds, smoke test]
    e2e[e2e: Compose stack,<br/>Playwright, load smoke]
    mon[monitoring config:<br/>alert rule tests]
  end

  subgraph cd[CD: main only]
    img[images: 7 Docker images<br/>to GitHub Container Registry]
    dep[deploy: SSH, migrations,<br/>health, rollback]
    note[notify: Telegram]
  end

  dev --> lint
  pr --> ci
  manual --> ci
  main --> ci
  ci -->|all green| img --> dep --> note
  ci -.->|a failure| note
```

The order of the steps inside a deployment:

```mermaid
sequenceDiagram
  participant GA as GitHub Actions (deploy)
  participant S as VPS (deploy.sh)
  participant R as GitHub Container Registry
  GA->>S: docker login (token of this run)
  GA->>S: deploy.sh <commit>
  S->>S: git checkout <commit>
  S->>R: docker compose pull (images :<commit>)
  S->>S: compose up: db-init migrates, then the services start
  S->>S: wait until every container is healthy
  alt healthy
    S-->>GA: deployed, recorded in deployed.env
  else not healthy
    S->>S: previous commit and images started again
    S-->>GA: exit 1 (rolled back)
  end
  GA->>S: docker logout
  GA->>GA: curl https://dasiah.app/health
```

## Tool

**GitHub Actions**: the repository is on GitHub, so the pipeline, its secrets, the image registry
(GitHub Container Registry) and the protection of `main` are in one place with no extra server.

- Runners: GitHub-hosted `ubuntu-24.04`, with Docker and Chrome preinstalled (used by
  Testcontainers and Playwright).
- One workflow file, [ci.yml](../.github/workflows/ci.yml), and one composite action for the
  common set-up, [setup](../.github/actions/setup/action.yml) (Node.js of `.nvmrc`, pnpm of
  `package.json`, cached store, `pnpm install --frozen-lockfile`).
- Checked by actionlint (with shellcheck of every `run:` step).

## Stages: what is automated and why

### Triggers

| Event | Runs | Why |
| --- | --- | --- |
| Pull request | every check | a change is judged before it reaches `main` |
| Push to `main` (a merge) | every check, then images, deployment, notification | `main` is what runs on https://dasiah.app |
| Push to `develop` | lint and audit only | quick feedback on the working branch; the full run comes with the pull request |
| Manual (`workflow_dispatch`) | every check and the mutation tests | on demand, e.g. the slow mutation run |

A newer push cancels an older run of the same branch, except on `main`: a deployment is never cut
off half-way.

### Jobs

| Job | Steps | Why |
| --- | --- | --- |
| `lint` | ESLint (`--max-warnings 0`, layer rules), Prettier check, ESLint results on the summary, `pnpm audit` (high and critical fail) | style and simple bugs, layer boundaries (SQL only in repositories, web layers), vulnerable dependencies |
| `check` | TypeScript (strict) for all packages, unit tests, web production build | fast: types and logic; the front end compiles |
| `integration` | unit and integration tests with coverage (Testcontainers: PostgreSQL + PostGIS, RabbitMQ, Redis), thresholds per workspace, JUnit and coverage as artifacts | the services against real infrastructure; coverage below the thresholds fails |
| `contracts` | OpenAPI and AsyncAPI lint (Redocly), generated types up to date | the API and events are designed first; code and contracts cannot drift |
| `database` | bootstrap, migrations up → down → up, seeds, SQL smoke test, data dictionary up to date | every migration can be applied and undone; the documentation of the database matches |
| `e2e` | the whole stack in Docker Compose (images built from the commit), Playwright in Chrome, a short load test and the rate limits | the product works as a user sees it, in the same containers as production |
| `monitoring` | Prometheus config, unit tests of the alert rules, Alertmanager, Loki and Alloy configs | a broken alert rule or monitoring config never reaches the server |
| `mutation` (manual) | Stryker | how good the tests are, not only how much they cover |
| `images` (main) | 7 images built with Buildx and pushed to `ghcr.io/<owner>/<repo>/<name>:<commit>` and `:main` | one immutable, tested version per commit; the server pulls instead of building |
| `deploy` (main) | SSH to the VPS, `deploy.sh <commit>`: checkout, pull, migrations, start, health; rollback on failure; `curl /health` | delivery without manual steps |
| `notify` (main) | result to Telegram (deployed, failed, not deployed) with the run link | the owner learns about every release and every failure |

The checks run in parallel (about 10 minutes for the slowest, `e2e`); `images` waits for all of
them, `deploy` for `images`.

## Artifacts

| Artifact | Made by | Kept |
| --- | --- | --- |
| Docker images `tools`, `identity`, `transit-data`, `accessibility`, `places`, `gateway`, `web` (`ghcr.io/<owner>/<repo>/<name>:<commit>` and `:main`, label `org.opencontainers.image.revision`) | `images` | GitHub Container Registry (private); on the server a week after they stop running |
| Web build (`apps/web/dist`) | `check` (`pnpm web:build`), and inside the `web` image | in the image |
| Coverage (HTML, lcov, JSON summary) and JUnit test report | `integration` | 90 days, artifact `coverage-and-test-results` |
| Playwright report, test results, container logs | `e2e` (on failure) | 7 days, artifact `e2e-report` |
| Mutation report | `mutation` | 90 days, artifact `mutation-report` |
| Summary page: test counts, linter results, coverage | `lint`, `check`, `integration`, `e2e` | with the run |

## Environments

| Environment | Where | How it is made | Data |
| --- | --- | --- | --- |
| **Development** | the developer's machine | `pnpm infra:up` + services on the host, or `pnpm full:up` (everything in Docker); optional `pnpm monitoring:up` | local database, synthetic feed "testville", demo accounts |
| **Test** | GitHub Actions runners, created and thrown away per run | Testcontainers per test file; the end-to-end stack `heatmap-e2e` (`pnpm e2e:up`) with generated secrets; `infra/compose/e2e.yml` | fresh every run |
| **Production** | the VPS, https://dasiah.app | Terraform (`infra/terraform/vps`) once; then the pipeline on every merge into `main` (GitHub environment `production`) | real timetable of Warsaw, real users |

The same images and Compose files run in test and production; the differences are override files
(`e2e.yml`, `vps.yml`) and environment variables.

## Quality and errors

- **Fail fast:** every tool exits non-zero on a problem (ESLint `--max-warnings 0`, Prettier
  `--check`, `tsc`, Vitest coverage thresholds, Playwright, `pnpm audit --audit-level high`,
  `promtool test rules`).
- **Readable:** one job per concern with a descriptive name; numbered, named steps; the summary
  page of a run shows the test counts per report (passed, failed, skipped, time, failed tests by
  name), the ESLint result (files, errors, warnings, each problem) and the coverage per workspace.
  Vitest also writes GitHub annotations on the failing lines.
- **No deployment after a failure:** `images` needs every check job; `deploy` needs `images`.
- **Started successfully:** `docker compose up --wait` waits for the health check of every
  container (each service's `/health/ready` checks its database, broker and dependencies); then
  the pipeline checks https://dasiah.app/health from outside.
- **Deployment failure:** the previous commit and images are started again
  ([deploy.sh](../infra/deploy/deploy.sh)); the job fails and Telegram says so.
  [scripts/deploy-test.sh](../scripts/deploy-test.sh) shows both paths: a good version
  deployed, a version whose gateway cannot start rolled back.

## Security

- **Secrets in GitHub Secrets:** `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`; read into `env:` of the steps that need them, masked
  in logs. No secret in the code or in the YAML.
- **Least privilege:**
  - jobs get `contents: read`; only `images` may write packages, only `deploy` may read them;
  - the SSH key is used for nothing but deployments;
  - the host key is pinned, not trusted on first use;
  - the server gets a registry token of the run, logged out after the deployment.
- **The application's secrets never leave the server:** database passwords, the JWT signing key,
  the bot token of the alerts are written by Terraform to `/opt/heatmap/.env.vps` (mode 600).
  Images contain no secret.
- **Static analysis:**
  - `pnpm audit` on every push (high and critical fail);
  - overrides for vulnerable transitive packages ([specs/backend.md#dependencies](backend.md#dependencies));
  - ESLint with `typescript-eslint` strict rules;
  - actionlint for the workflow.

## Advanced directions

**1. Advanced CD**
- *Rollback:* automatic, to the previous commit and images, when a container is not healthy
  ([deploy.sh](../infra/deploy/deploy.sh), tested by [deploy-test.sh](../scripts/deploy-test.sh)).
- *Automatic database migration in CD:* the `db-init` container runs every service's migrations
  before the services start; the services wait for it (`service_completed_successfully`).
  Migrations only add, so a rollback runs on the new schema.

**2. Containerization**
- *Multi-stage builds:* service and web images
  ([infra/docker](../infra/docker), see [containerization.md](containerization.md)).
- *Docker Compose:* 13 services plus 7 for monitoring, the same files in test and production.

**3. Observability**
- *Monitoring:* Prometheus and Grafana; logs in Loki; alerts to Telegram
  ([backend.md#monitoring](backend.md#monitoring)).
- *Auto-tagging:* every image is tagged with the commit (and `main`) and labelled with
  `org.opencontainers.image.revision`.
- *Pipeline status to Telegram:* job `notify`.

**4. Quality gates**
- *Coverage:* thresholds per workspace in [vitest.config.ts](../vitest.config.ts) (back end
  lines 85 %, branches 70 %, functions 80 %; measured about 94 / 80 / 93 %); a run below them
  fails.
- *Mutation score:* `stryker.config.json` fails below 85 %.
- *PR rules:* `main` is protected by a branch rule (GitHub reports it as protected). The rule
  should require a pull request and the status checks of this pipeline; required reviews are
  possible in the same rule ([One-time setup](#one-time-setup)).
- *SonarQube Cloud:* planned (backend plan B.11).

**5. Infrastructure as Code**
- Terraform ([infra/terraform/vps](../infra/terraform/vps)) prepares the server: Docker, firewall,
  swap, secrets, own OSRM, monitoring on or off, the deployment key.
- It is versioned in Git with the code; one `terraform apply` recreates the environment.

## One-time setup

In the repository settings on GitHub (Settings → Secrets and variables → Actions):

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `DEPLOY_SSH_KEY` | private key `~/.ssh/dasiah_ci_deploy` (its public half is `deploy_public_key` in `terraform.tfvars`) |
| Secret | `DEPLOY_HOST` | IP or name of the server |
| Secret | `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <host>`, compared with your own `~/.ssh/known_hosts` |
| Secret | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | optional: pipeline results to Telegram |
| Variable | `DEPLOY_ENABLED` | `true` switches the job `deploy` on |
| Environment | `production` | optional: required reviewers before a deployment |
| Branch rule for `main` | require a pull request and the status checks | the quality gate for every change |
