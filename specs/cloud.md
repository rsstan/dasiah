# Cloud

DASIAH runs in **Hetzner Cloud**: one cloud server with the whole application in containers,
Hetzner's managed **Object Storage** for the timetable files and the database backups, and a
Hetzner **Cloud Firewall** in front of the server; all of it set up by Terraform from this
repository and updated by the CI/CD pipeline.

**Public URL: https://dasiah.app** (health: https://dasiah.app/health, API documentation:
https://dasiah.app/api/docs, Grafana: https://grafana.dasiah.app).

## Contents

- [Where each criterion is met](#where-each-criterion-is-met)
- [Architecture](#architecture)
- [Resources](#resources)
- [Managed services](#managed-services)
- [Reproduce the environment](#reproduce-the-environment)
- [Secrets](#secrets)
- [Network and access](#network-and-access)
- [Reliability](#reliability)
- [Monitoring and logging](#monitoring-and-logging)
- [Security and least privilege](#security-and-least-privilege)
- [Costs](#costs)
- [Evidence](#evidence)

## Where each criterion is met

**Minimum**

| Criterion | Where |
| --- | --- |
| Deploy, configure and operate in a cloud | Hetzner Cloud: server, Object Storage, Cloud Firewall ([Architecture](#architecture)) |
| At least one component deployed, reachable by a public URL | the full stack, https://dasiah.app |
| Documentation to reproduce | [Reproduce the environment](#reproduce-the-environment); [microservices.md](microservices.md#c-terraform-on-a-vps-production) |
| At least one managed cloud service | Hetzner Object Storage (S3 API), Hetzner Cloud Firewall ([Managed services](#managed-services)) |
| Sensitive values stored securely, none in the repository | [Secrets](#secrets) |
| Git with history; architecture and resources documented | this repository; [Architecture](#architecture), [Resources](#resources) |
| Reachable during evaluation; firewall and ports | restart policies, health-gated deployments with rollback, uptime monitor; Cloud Firewall and ufw: 22, 80, 443 only ([Network](#network-and-access)) |
| No unnecessary paid resources | [Costs](#costs) |

**Maximum**

| Criterion | Where |
| --- | --- |
| Full stack in containers, CI/CD | Docker Compose ([containerization.md](containerization.md)); GitHub Actions deploys every merge into `main` with rollback ([cicd.md](cicd.md)) |
| At least two managed services | Object Storage and Cloud Firewall in Hetzner; GitHub Container Registry for the images |
| Infrastructure as Code | Terraform, [infra/terraform/vps](../infra/terraform/vps): firewall, bucket use, server configuration, secrets, deployment |
| Monitoring and logging; automated restarts; fault tolerance tested | Hetzner Console metrics of the server; Prometheus, Grafana, Loki, Alertmanager ([backend.md#monitoring](backend.md#monitoring)); `restart: unless-stopped`; [Reliability](#reliability) with the tests |
| IAM, least privilege, costs, security documented | [Security](#security-and-least-privilege), [Costs](#costs) |
| Evidence (screenshots, secrets hidden) | [Evidence](#evidence) |
| Full reproducibility | `terraform apply` with `terraform.tfvars` ([Reproduce](#reproduce-the-environment)) |

## Architecture

```mermaid
flowchart LR
  user([Browser]) -->|HTTPS dasiah.app| fw

  subgraph hetzner[Hetzner Cloud, project of the owner]
    fw[Cloud Firewall<br/>22, 80, 443, ICMP] --> vm
    subgraph vm[Server cx43, nbg1 Nuremberg<br/>Ubuntu 24.04, Docker Compose]
      caddy[web: Caddy<br/>TLS Let's Encrypt] --> gw[gateway]
      gw --> svc[identity, transit-data,<br/>accessibility, places]
      svc --> pg[(PostgreSQL + PostGIS)]
      svc --> mq[(RabbitMQ)]
      svc --> rd[(Redis)]
      svc --> osrm[OSRM Warsaw]
      mon[monitoring: Prometheus,<br/>Grafana, Loki, Alertmanager]
    end
    s3[(Object Storage, nbg1<br/>bucket dasiah, private)]
  end

  svc -->|GTFS archives,<br/>timetable artifacts| s3
  vm -->|nightly backups| s3

  subgraph github[GitHub]
    ga[Actions: checks, images, deploy] --> ghcr[(Container Registry)]
  end
  ga -->|SSH, deploy key| vm
  ghcr -->|docker pull| vm
  tf[Terraform, owner's machine] -->|API token| fw
  tf -->|SSH| vm
  mon -->|alerts| tg[Telegram]
  up[UptimeRobot] -->|/health| caddy
  hc[healthchecks.io] -.dead man's switch.- mon
```

Server and bucket are in the same location (Nuremberg): transfers are fast and stay in Hetzner's
network. The backups are outside the server (another service, not its disk); for copies that
survive the loss of the whole location, a second bucket in another location (fsn1 or hel1) can be
added to the backup job.

## Resources

| Resource | Kind | Where / name | Managed by |
| --- | --- | --- | --- |
| Server | Hetzner Cloud server `cx43` (8 shared vCPU, 16 GB RAM, 160 GB disk, x86), Ubuntu 24.04 | nbg1, `ubuntu-16gb-nbg1-1`, public IPv4 | created in the console; configured by Terraform (Docker, ufw, swap, secrets, stack) |
| Cloud Firewall | Hetzner managed firewall | `dasiah-app`, attached to the server | Terraform ([hcloud.tf](../infra/terraform/vps/hcloud.tf)) |
| Object Storage bucket | Hetzner managed S3-compatible storage, private, no object lock | nbg1, `dasiah` | created in the console; used through Terraform settings |
| Domain | DNS A records `dasiah.app`, `grafana.dasiah.app` | registrar of the owner | by hand |
| TLS certificates | Let's Encrypt | on the server (Caddy) | automatic |
| Container images | GitHub Container Registry | `ghcr.io/rsstan/dasiah/<name>:<commit>` | CI/CD |
| Pipeline | GitHub Actions | `.github/workflows/ci.yml` | repository |
| Monitoring outside | UptimeRobot (uptime), healthchecks.io (dead man's switch), Telegram bot | accounts of the owner | by hand |

## Managed services

| Service | What for | How it is used |
| --- | --- | --- |
| **Hetzner Object Storage** (S3 API) | raw GTFS archives (`raw/`), timetable artifacts (`artifacts/`), database backups (`backups/<time>/`) | transit-data's storage driver `s3` ([storage.ts](../services/transit-data/src/storage.ts), `STORAGE_DRIVER=s3`); the nightly backup ([backup.sh](../infra/backup/backup.sh)) |
| **Hetzner Cloud Firewall** | network filter in front of the server | Terraform resource `hcloud_firewall` with inbound SSH, HTTP, HTTPS, ICMP |
| **GitHub Container Registry** | the application's images | pushed by CI, pulled by the server with a token of the deployment run |

## Reproduce the environment

**Once, in the Hetzner Console:**
1. A project and a server: type `cx43` (8 vCPU, 16 GB) or larger, Ubuntu 24.04 or newer, your SSH key. Its public IP
   goes to the DNS A records of the domain and of `grafana.<domain>`.
2. Object Storage: a bucket (private, object lock off), then S3 credentials (access and secret
   key).
3. Security → API tokens: a token with read & write (for the firewall).

**Then, from this repository:**

```bash
cd infra/terraform/vps
cp terraform.tfvars.example terraform.tfvars    # fill in; git-ignored
terraform init
terraform apply                                  # firewall, server configuration, the whole stack
terraform output url                             # https://<domain>
terraform output -raw grafana_password
```

The `terraform.tfvars` values (names only; the values never go into Git):

| Variable | Value |
| --- | --- |
| `host`, `ssh_user`, `ssh_private_key_path` | the server's IP, `root`, your SSH key |
| `repository_url`, `git_ref`, `domain` | this repository, `main`, your domain |
| `hcloud_token`, `hcloud_server_name` | the API token, the server's name |
| `object_storage_bucket`, `object_storage_location`, `object_storage_access_key`, `object_storage_secret_key` | the bucket and its credentials |
| `osrm_cities`, `monitoring`, `telegram_*`, `deadman_url`, `deploy_public_key` | own car routing, monitoring, alerts, CI deployment key |

**What `terraform apply` does:**
- creates the Cloud Firewall and attaches it;
- installs Docker, ufw and swap on the server;
- writes the secrets to `/opt/heatmap/.env.vps` (mode 600);
- copies files already on the server into the bucket;
- installs the nightly backup;
- builds OSRM data for the configured cities;
- starts the stack and waits until it is healthy.

A second `apply` without changes changes nothing. Afterwards every merge into `main` is
deployed by the pipeline ([cicd.md](cicd.md)).

**Restore the database from a backup:**
- `infra/backup/restore-check.sh` restores the latest backup into an empty database and compares it
  with the live one, without touching the live one;
- [scripts/db-restore.sh](../scripts/db-restore.sh) is the procedure for a real restore.

## Secrets

| Secret | Kept in | Reaches |
| --- | --- | --- |
| Database role passwords, RabbitMQ password, JWT signing key, demo password, Grafana password | generated by Terraform (`random_password`, `tls_private_key`); in the Terraform state on the owner's machine (git-ignored) | `/opt/heatmap/.env.vps` on the server, mode 600, readable by root only; then the containers' environment |
| Hetzner API token, Object Storage keys, Telegram bot token, healthchecks.io URL | `terraform.tfvars` on the owner's machine (git-ignored), Terraform `sensitive` variables (hidden in plans and logs) | API token: Terraform only; the rest: `.env.vps` |
| CI deployment key, server host key, Telegram for pipeline messages | GitHub Secrets of the repository | the deployment job only, masked in logs |
| Registry credentials of the server | a token of the deployment run | the server during one deployment, logged out afterwards |

- **None of them is in the repository:**
  - `.gitignore` covers `.env*`, `*.tfvars`, `*.tfstate`;
  - `.env.example` and `terraform.tfvars.example` hold names only;
  - images carry no secret.
- **Hetzner has no secret manager** like AWS Secrets Manager. The cloud-side storage is therefore
  Terraform's sensitive variables and state on the owner's machine plus the root-only env file on
  the server, and GitHub Secrets for CI. A remote, encrypted Terraform state (e.g. in the bucket
  with server-side encryption) is the next step when more people deploy.

## Network and access

| Layer | Allows in | Notes |
| --- | --- | --- |
| Hetzner Cloud Firewall | TCP 22, 80, 443; ICMP | filters before the server; outbound open |
| ufw on the server | 22, 80, 443 | second layer |
| Docker | only `web` publishes 80 and 443 | Docker writes its own rules in front of ufw, so no other container publishes a port on the server (`vps.yml`) |
| Compose networks | `data` internal (no internet for the databases) | [containerization.md#networks](containerization.md#networks) |
| SSH | keys only (the owner's, and the CI deployment key) | |
| Application | HTTPS only (HTTP redirects), HSTS; Grafana with a login; Prometheus, Alertmanager, Loki not reachable from outside | |

## Reliability

- **Automatic restarts:**
  - every container has `restart: unless-stopped`;
  - Docker starts on boot, so the stack comes back after a reboot of the server;
  - health checks of every service; a container that is not healthy keeps the stack from being
    reported ready.
- **Deployments:** health-gated with automatic rollback ([cicd.md](cicd.md#quality-and-errors)).
- **Backups:**
  - nightly at 02:30 UTC into the bucket (outside the server), kept 14 days;
  - a restore into an empty database is tested by `restore-check.sh`: 37 tables, 529 449 rows,
    identical to the live database (local stack, 2026-12-04).
- **Fault tolerance tests** (local stack, 2026-12-04):

| Test | Result |
| --- | --- |
| A service process ends (accessibility) | restarted by its restart policy, healthy again after 6 s ([evidence](../docs/evidence/cloud.md#fault-tolerance)) |
| Stop the database for 20 s | the gateway reports `503 not ready` within 2 s and answers map requests with a 503 problem instead of hanging; 13 s after the database is back everything is ready again. The test found that the services ended when PostgreSQL closed their idle connections; fixed in the shared pool, with a regression test |
| Broken release | rolled back to the previous version ([deploy-test.sh](../scripts/deploy-test.sh)) |
| Reboot of the server | everything restarts (`restart` policies, Docker enabled); planned on dasiah.app with the next maintenance (plan D.1) |

- **Not highly available:**
  - one server is a single point of failure, a deliberate cost decision for a diploma project;
  - the uptime monitor reports an outage at once;
  - the server can be rebuilt from Terraform and the backups within an hour.
- **Scaling:** vertical (a larger server type with one `terraform apply`); the services are
  stateless and could run in several copies behind the gateway.

## Monitoring and logging

| What | Where |
| --- | --- |
| **Cloud-native:** CPU, disk and network graphs of the server | Hetzner Console → server → Graphs |
| Metrics of the services, the server, the containers | Prometheus + Grafana, https://grafana.dasiah.app |
| Logs of every container, searchable by correlation id | Loki (Grafana dashboard "Logs") |
| Alerts (a service down, 5xx, disk, memory) | Alertmanager → Telegram |
| Outside: site down, monitoring down | UptimeRobot (`/health`), healthchecks.io (dead man's switch) |
| Traces | Jaeger (inside the network) |

## Security and least privilege

- **Hetzner API token:**
  - used only by Terraform on the owner's machine, to manage the firewall;
  - never on the server or in CI.
  - Hetzner tokens are per project (read or read & write) and have no finer roles. So the
    dasiah resources belong in a **project of their own**: then the token and the S3
    credentials reach nothing else.
- **Object Storage credentials:**
  - used by transit-data and the backup job only;
  - the bucket is private (anonymous requests get 403).
- **CI:**
  - a dedicated SSH key for deployments;
  - the host key pinned;
  - jobs with `contents: read`, and only the jobs that need it may write or read packages.
- **Server:**
  - SSH with keys only;
  - two firewalls;
  - containers as non-root users;
  - databases without internet access;
  - secrets in a root-only file.
- **Application:** Argon2id passwords, short-lived JWT signed with Ed25519, rate limits, CSP,
  HSTS, `pnpm audit` in CI ([backend.md](backend.md), [cicd.md#security](cicd.md#security)).

## Costs

Prices from the Hetzner API (net, per month, December 2026):

| Resource | Price | Note |
| --- | --- | --- |
| Server `cx43`, nbg1 (`ubuntu-16gb-nbg1-1`) | **€15.99** (€19.67 with VAT) | 8 shared vCPU, 16 GB, 160 GB disk |
| Object Storage | base price per project (Hetzner price list); includes storage and traffic far above this use (a few MB of backups per night, GTFS archives of a few hundred MB) | |
| Cloud Firewall | free | |
| GitHub Actions, Container Registry | free for public repositories | |
| UptimeRobot, healthchecks.io | free plans | |

**Why `cx43`:**
- measured use is about 1 GB for the application and up to about 2 GB more with monitoring;
  peaks come while OSRM data is built and a city-size feed is imported
  ([containerization.md#resources](containerization.md#resources));
- 16 GB holds all of it with room to spare;
- shared vCPUs suffice: the load is short bursts (a map is computed in about a second), not
  constant computation.

**Clean-up after the evaluation:**
- `terraform destroy` removes the firewall;
- the server and the bucket are deleted in the console (export the backups first if they are to
  be kept);
- nothing else is billed.

## Evidence

Screenshots go to `docs/evidence/cloud/`, with tokens, keys and IP addresses blacked out:
1. Hetzner Console: the server (type, location, status) and its Graphs;
2. Hetzner Console: the firewall `dasiah-app` with its rules and the attached server;
3. Hetzner Console: the bucket `dasiah` with the folders `raw/`, `artifacts/`, `backups/`;
4. GitHub Actions: a run of `main` with the jobs `images` and `deploy` and the summary page;
5. Grafana: the dashboards "Services" and "Server and containers";
6. Telegram: an alert and its "resolved" message; a pipeline message;
7. https://dasiah.app in the browser.

Measured results: [docs/evidence/cloud.md](../docs/evidence/cloud.md).
