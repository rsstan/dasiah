# Back end

> [!WARNING]
> **Work in progress.** This document grows with phase B of [docs/plan.md](../docs/plan.md);
> sections are added as the steps are done (2026-12-01).

How the services are built, how to run them and where each back-end criterion is met:
[microservices.md](microservices.md). This document explains the inside of a service.

## Contents

- [Layers](#layers)
- [SOLID](#solid)
- [Repeated values](#repeated-values)
- [Dependencies](#dependencies)

## Layers

Every service has the same layers. A layer calls only the one below it:

| Layer | Folder | Does | Example |
| --- | --- | --- | --- |
| Routes | `http/routes.ts` or `app.ts` | Validate input against the OpenAPI contract, call a use case, shape the response | [accessibility routes](../services/accessibility/src/http/routes.ts) |
| Use cases | `usecases/`, `calculation/`, `import/`, `timetable/` | Business rules, transactions, events | [CalculationService](../services/accessibility/src/calculation/calculations.ts) |
| Repositories | `repositories/` | Every SQL statement, through Drizzle ORM | [calculations repository](../services/accessibility/src/repositories/calculations.ts) |
| Domain | `domain/`, `raptor/` | Pure computation, no I/O | [RAPTOR](../services/accessibility/src/raptor/raptor.ts) |

The rule "SQL only in repositories" is enforced: ESLint refuses an import of `drizzle-orm`, `pg`
or `pg-copy-streams` anywhere else ([eslint.config.js](../eslint.config.js)). The Drizzle tables
mirror the SQL migrations and are compared with the real database by
[drizzle-schema.itest.ts](../tests/cross-service/src/drizzle-schema.itest.ts).

## SOLID

| Principle | Where in the code | How |
| --- | --- | --- |
| **S**ingle responsibility | [routes](../services/accessibility/src/http/routes.ts) -> [CalculationService](../services/accessibility/src/calculation/calculations.ts) -> [repository](../services/accessibility/src/repositories/calculations.ts) | The route knows HTTP, the use case knows the cache and the single-flight rule, the repository knows the tables. The OSRM client ([osrm.ts](../services/accessibility/src/car/osrm.ts)) only talks to OSRM; RAPTOR ([raptor.ts](../services/accessibility/src/raptor/raptor.ts)) only computes. |
| **O**pen/closed | [EventConsumer](../packages/common/src/messaging/consumer.ts) with a handler map, e.g. [places history](../services/places/src/usecases/history.ts); the gateway's [route table](../packages/contracts/src/index.ts) | A new event is consumed by adding a handler, without changing the consumer (inbox, retries, dead-lettering stay as they are). A new public route is added to the contract; the gateway reads it from the generated table. Errors: a new problem type is a new `AppError` subclass ([errors.ts](../packages/common/src/errors.ts)); the global handler ([server.ts](../packages/common/src/server.ts), `toProblem`) does not change. |
| **L**iskov substitution | [`Database`](../packages/common/src/db.ts) in every repository | A repository takes a `Database` and works the same with the pool, with a transaction from `transaction()` and with a consumer's connection wrapped by `databaseOf()`. Every `AppError` subclass can stand where `AppError` is expected; the handler maps each to its status. |
| **I**nterface segregation | [`Storage`](../services/transit-data/src/storage.ts), [`BrokerAttachment`](../packages/common/src/messaging/broker.ts), [`AppContext`](../services/accessibility/src/context.ts) | The importer and the artifact store see a small storage interface, not the file system. The broker needs from publishers and consumers only `attach`. Each service's context holds only what its use cases use. |
| **D**ependency inversion | [`createService`](../services/accessibility/src/app.ts) (composition root), [`startService`](../packages/common/src/main.ts) | Use cases receive their dependencies (context, OSRM clients, transit client) through the constructor; `createService` wires them. Tests pass stubs instead ([osrm-stub.ts](../services/accessibility/src/test-support/osrm-stub.ts), [transit-stub.ts](../services/accessibility/src/test-support/transit-stub.ts)). `startService` runs any app given its `loadConfig` and `create`, so the five `main.ts` are three lines each. |

## Repeated values

| Value | One place | Used by |
| --- | --- | --- |
| Role names (`user`, `admin`) | [roles.ts](../packages/contracts/src/roles.ts) (`ROLE`, `isRole`, `isAdmin`) | Gateway token check and route access, identity, transit-data admin routes, web client |
| Problem types of accessibility | [problems.ts](../services/accessibility/src/problems.ts) | Use cases, OSRM client, routes, error codes of failed calculations |
| City time zone | `transit.cities.timezone` (reference data) | Served with the hex-access artifact; accessibility takes "today" in the city's zone from it |
| Event names | AsyncAPI ([heatmap-events.yaml](../contracts/asyncapi/heatmap-events.yaml)) -> generated types | Handler maps are keyed by the generated event union, so a misspelt name does not compile |

## Dependencies

- Only open-source packages from npm, with exact versions in `package.json` and the lockfile;
  no paid libraries.
- `pnpm deps:audit` (`pnpm audit --audit-level high`) runs in CI with the linter on every push
  and pull request: a critical or high advisory in any dependency fails the build.
- Advisories in packages we do not depend on directly are fixed with `overrides` in
  [pnpm-workspace.yaml](../pnpm-workspace.yaml), each pinned to the vulnerable range only.
  On 2026-12-01 these were cross-spawn (critical, Windows only), glob, minimatch and qs, all in
  dev and test tools (testcontainers, node-pg-migrate, typescript-eslint, Stryker). After the
  overrides `pnpm audit` reports no known vulnerabilities, and the tools were checked: lint, all
  450 tests (Testcontainers, migrations) and a Stryker dry run.

