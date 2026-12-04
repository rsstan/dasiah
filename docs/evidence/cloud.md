# Cloud: measurements and checks

Results for [specs/cloud.md](../../specs/cloud.md), 2026-12-04. Screenshots of the Hetzner Console,
GitHub Actions, Grafana and Telegram go to `docs/evidence/cloud/` (keys, tokens and IP addresses
blacked out).

## Hetzner resources (from the API)

| Resource | Facts |
| --- | --- |
| Server `ubuntu-16gb-nbg1-1` | `cx43`: 8 shared vCPU, 16 GB RAM, 160 GB disk, x86, nbg1, Ubuntu 24.04, running |
| Bucket `dasiah` | nbg1, private: an anonymous request answers 403, the only grant is the owner's |
| Cloud Firewall | `dasiah-app` planned by Terraform (`terraform plan`: firewall and its attachment, inbound 22, 80, 443, ICMP) |
| Price (net, month) | `cx43` €15.99 |

## Object storage driver

The S3 driver of transit-data against the real bucket (a probe object, deleted afterwards):

- bucket reachable;
- an object written and read back;
- `exists` true, a missing object `undefined`.

Against an S3 API in a container (`storage.itest.ts`, Adobe S3Mock): files of several MB, buffers,
overwrite, missing objects, invalid keys, a bucket that does not exist; 5 tests pass.

## Backup and restore

Local stack, real bucket (the test backup deleted afterwards):

| Step | Result |
| --- | --- |
| `infra/backup/backup.sh` | 4 dumps, 3.7 MB, with SHA256SUMS, uploaded to `s3://dasiah/backups/20261204T214039Z/` |
| `infra/backup/restore-check.sh` | downloaded, checksums ok, restored into an empty database: 37 tables, 529 449 rows, every table equal to the live database; the check database dropped |

## Fault tolerance

Local stack (`pnpm full:up`), 2026-12-04:

| Test | Result |
| --- | --- |
| The process of accessibility ends (SIGTERM to its PID 1 from inside the container; `docker kill` would count as a deliberate stop, which Docker never restarts) | restarted by `restart: unless-stopped`, healthy again after **6 s**; the gateway ready all along afterwards |
| PostgreSQL stopped for 20 s | the gateway reports `503` within 2 s; a map request answers 503 (a problem response, not a hang); 13 s after the database is back everything is ready and a map is computed (201) |
| — found by this test | the services ended when PostgreSQL closed their idle connections ("terminating connection due to administrator command") and were restarted by Docker 3 times. Fixed: the pool now listens for these errors and only logs them ([db.ts](../../packages/common/src/db.ts)); regression test in `db.itest.ts` (fails without the fix with exactly this error) |
| A release whose gateway cannot start | rolled back to the previous version (`scripts/deploy-test.sh`) |
