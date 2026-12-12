# Front-end

> [!WARNING]
> **Work in progress.** The project is still being developed: pages, components and this document
> may change. The state described here is the current one in this branch.

## Contents

- [How to run](#how-to-run)
- [Where each criterion is implemented](#where-each-criterion-is-implemented)
- [Live application](#live-application)
- [At a glance](#at-a-glance)
- [Architecture diagram](#architecture-diagram)
- [Architecture approach](#architecture-approach)
- [Modules and loading](#modules-and-loading)
- [Performance](#performance)
- [Routes](#routes)
- [State management](#state-management)
- [User flows and navigation](#user-flows-and-navigation)
- [API used by the client](#api-used-by-the-client)
- [Errors, loading and logging](#errors-loading-and-logging)
- [Forms and lists](#forms-and-lists)
- [Components and styles](#components-and-styles)
- [Theme, accessibility, chart](#theme-accessibility-chart)
- [Tests](#tests)
- [Tech stack and why](#tech-stack-and-why)

## How to run

> [!IMPORTANT]
> The front-end needs the back-end services, so the whole project is started together. **The full
> instructions (ports, accounts, settings, server) are in
> [specs/microservices.md → How to run](microservices.md#how-to-run).** Below is the short version.

| Option | Commands | Open |
| --- | --- | --- |
| 1. Only look | nothing to install | <https://dasiah.app> |
| 2. Everything in Docker (needs only Docker) | see below | <http://localhost:8000> |
| 3. Front-end development with live reload (needs also Node.js 24 and pnpm) | option 2, then see below | <http://localhost:5173> |

Option 2, in the repository root:

```bash
docker compose -f compose.setup.yaml run --rm setup   # once: creates .env
docker compose up -d --build --wait                    # first time 5-10 minutes
```

Option 3, after option 2:

```bash
corepack enable
pnpm install
GATEWAY_URL=http://localhost:8000 pnpm web:dev        # /api goes to the services in Docker
```

Other commands: `pnpm web:build` (production build in `apps/web/dist`), `pnpm test` (unit and component
tests), end-to-end tests: [specs/testing.md](testing.md#run-locally).

Sign in as `demo.user@example.com` or `demo.admin@example.com`; the password is `SEED_DEMO_PASSWORD` in
`.env` (locally). In the local Warsaw type `Central Station` as the start address.

## Where each criterion is implemented

| Criterion | Code | Description |
| --- | --- | --- |
| **Documentation** | | |
| Architecture diagram | | [Architecture diagram](#architecture-diagram) |
| Architecture approach | | [Architecture approach](#architecture-approach) |
| API for the client, with examples | [contracts/openapi/gateway.yaml](../contracts/openapi/gateway.yaml) | [API used by the client](#api-used-by-the-client) |
| User flows, navigation | | [User flows and navigation](#user-flows-and-navigation) |
| Tech stack justification | | [Tech stack and why](#tech-stack-and-why) |
| **Architecture** | | |
| Single-page application on a modern framework, bundler | [apps/web/](../apps/web/), [vite.config.ts](../apps/web/vite.config.ts) | [At a glance](#at-a-glance) |
| Components, pages and services separated | [pages/](../apps/web/src/pages/), [features/](../apps/web/src/features/), [shared/](../apps/web/src/shared/) | [Architecture diagram](#architecture-diagram) |
| Routing, protected pages | [router.tsx](../apps/web/src/app/router.tsx), [guards.tsx](../apps/web/src/app/guards.tsx) | [Routes](#routes) |
| Local and global state | [session.ts](../apps/web/src/features/auth/session.ts), [queryClient.ts](../apps/web/src/shared/api/queryClient.ts), [MapState.tsx](../apps/web/src/features/map/MapState.tsx) | [State management](#state-management) |
| Real API, typed data, one request layer | [client.ts](../apps/web/src/shared/api/client.ts), [models/types.ts](../apps/web/src/models/types.ts) | [API used by the client](#api-used-by-the-client) |
| **Implementation** | | |
| Reusable and layout components, own UI kit | [shared/ui/](../apps/web/src/shared/ui/), [SiteLayout.tsx](../apps/web/src/app/SiteLayout.tsx), [CityLayout.tsx](../apps/web/src/app/CityLayout.tsx) | [Components and styles](#components-and-styles) |
| Forms with validation | [AuthForm.tsx](../apps/web/src/features/auth/AuthForm.tsx), [validation.ts](../apps/web/src/shared/lib/validation.ts) | [Forms and lists](#forms-and-lists) |
| Lists and tables, search, filter, sort | [PlacesList.tsx](../apps/web/src/features/places/PlacesList.tsx), [AdminView.tsx](../apps/web/src/features/admin/AdminView.tsx), [AddressSearch.tsx](../apps/web/src/features/map/AddressSearch.tsx) | [Forms and lists](#forms-and-lists) |
| Responsive layout, CSS architecture | [tokens.css](../apps/web/src/styles/tokens.css), [index.css](../apps/web/src/styles/index.css) | [Components and styles](#components-and-styles) |
| ESLint, Prettier | [eslint.config.js](../eslint.config.js) | [Modules and loading](#modules-and-loading) |
| Logging | [logger.ts](../apps/web/src/shared/lib/logger.ts) | [Errors, loading and logging](#errors-loading-and-logging) |
| No unjustified inline styles, no `any` | | [Components and styles](#components-and-styles) |
| **Error handling** | | |
| Global error handler | [ErrorBoundary.tsx](../apps/web/src/app/ErrorBoundary.tsx) | [Errors, loading and logging](#errors-loading-and-logging) |
| Toasts; 401, 403, 404, 500 | [errorPolicy.ts](../apps/web/src/shared/api/errorPolicy.ts), [Toaster.tsx](../apps/web/src/shared/ui/Toaster.tsx), [NotFoundPage.tsx](../apps/web/src/pages/NotFoundPage.tsx), [ForbiddenPage.tsx](../apps/web/src/pages/ForbiddenPage.tsx) | [Errors, loading and logging](#errors-loading-and-logging) |
| Loading states | [Skeleton.tsx](../apps/web/src/shared/ui/Skeleton.tsx) | [Errors, loading and logging](#errors-loading-and-logging) |
| **Tests** | | |
| Unit and component tests | e.g. [session.test.ts](../apps/web/src/features/auth/session.test.ts), [AuthForm.test.tsx](../apps/web/src/features/auth/AuthForm.test.tsx), [PlacesList.test.tsx](../apps/web/src/features/places/PlacesList.test.tsx) | [Tests](#tests) |
| End-to-end tests | [tests/e2e/src/](../tests/e2e/src/) | [Tests](#tests) |
| **Maximum** | | |
| Direction 1: feature modules, lazy routes | [boundaries.js](../apps/web/eslint/boundaries.js), [router.tsx](../apps/web/src/app/router.tsx) | [Modules and loading](#modules-and-loading) |
| Direction 3: performance | [hexagons.worker.ts](../apps/web/src/features/map/hexagons.worker.ts), [useHexagons.ts](../apps/web/src/features/map/useHexagons.ts) | [Performance](#performance), [measurements](../docs/evidence/frontend-performance.md) |
| Direction 4: theme, accessibility, chart | [theme.ts](../apps/web/src/shared/lib/theme.ts), [accessibility.spec.ts](../tests/e2e/src/accessibility.spec.ts), [ClassChart.tsx](../apps/web/src/features/map/ClassChart.tsx) | [Theme, accessibility, chart](#theme-accessibility-chart) |

Evidence and status of every requirement:
[requirements matrix](../docs/07-requirements-matrix.md#front-end-minimum).

## Live application

**<https://dasiah.app>**

| Page | Link | What to look at |
| --- | --- | --- |
| Home | [dasiah.app](https://dasiah.app/) | Cities, search, light and dark theme (button in the menu) |
| Warsaw | [/cities/waw](https://dasiah.app/cities/waw) | Click the map to choose a start point: coloured cells, class chart, cell details |
| A shared map | [/cities/waw?lat=52.2297&lon=21.0122](https://dasiah.app/cities/waw?lat=52.2297&lon=21.0122) | A map opened by its address alone (centre of Warsaw) |
| Sign in, create an account | [/sign-in](https://dasiah.app/sign-in) | Field validation, keyboard use |
| Saved places (protected) | [/places](https://dasiah.app/places) | Without signing in it leads to sign-in and back |
| 404 | [/no/such/page](https://dasiah.app/no/such/page) | Not-found page |

Warsaw uses the real timetable and real roads (own OSRM). Other cities are added by the
administrator on the Admin page (Cities): found by name, boundary checked on a small map, then
their feed source and car routing.

## At a glance

| | |
| --- | --- |
| What | A single-page application: pick a city, pick a start address, see the city coloured by how much slower public transport is than a car; accounts, saved places, history, administration |
| Code | [apps/web/](../apps/web/) |
| Framework | React 19 with TypeScript (strict, no `any`), built by Vite |
| Routing | React Router: a home page, one route per city (`/cities/:code`, built from the API), places, history, account, admin, sign-in, 404 |
| State | Server state in TanStack Query, client global state in Zustand, view settings in the URL, the rest local |
| UI | Own component kit (`shared/ui`) on design tokens; MapLibre GL for the map |
| API | The gateway's REST API; types generated from the OpenAPI contracts |
| Live | <https://dasiah.app> |
| Tests | 31 unit and component test files (Vitest, Testing Library in jsdom), Playwright end-to-end tests |

## Architecture diagram

Layers from top to bottom; an arrow means "uses". A layer never imports from a layer above it,
a feature is used from outside only through its public entry, and only `shared/api` and the
`api` modules of the features call the server; ESLint enforces all three
([Modules and loading](#modules-and-loading)).

```mermaid
flowchart TB
  subgraph app["app/ · composition"]
    router[router.tsx<br/>routes and guards]
    layouts[RootLayout · SiteLayout · CityLayout]
    providers[providers<br/>query client · toasts · error boundary]
  end
  subgraph pages["pages/ · one per route"]
    home[Home] & city[Map] & places[Places] & history[History] & account[Account] & admin[Admin] & signin[SignIn] & status[404 · 403]
  end
  subgraph features["features/ · one folder per domain area"]
    fmap[map<br/>MapView · AddressSearch · Legend · Status<br/>api: calculation, geocode]
    fplaces[places<br/>PlacesList · SavePlaceForm · api]
    fhistory[history<br/>HistoryList · api]
    fauth[auth<br/>AuthForm · session store]
    faccount[account<br/>AccountView]
    fadmin[admin<br/>AdminView · api]
    fcities[cities<br/>CityFilter · api]
  end
  subgraph shared["shared/ · no domain knowledge"]
    api[api<br/>fetch wrapper · query client · error policy]
    ui[ui<br/>component kit]
    lib[lib<br/>logger · validation · useParam · useDebounced]
    notes[notifications<br/>toast store]
  end
  models[models/<br/>types generated from OpenAPI]

  app --> pages --> features --> shared
  features --> models
  shared --> models

  classDef layer fill:#f8fafc,stroke:#94a3b8,color:#111;
  class app,pages,features,shared layer
```

Folder layout of [apps/web/src/](../apps/web/src/):

```text
app/          router, layouts (root, site, city), providers, guards, error boundaries
pages/        one component per route; composes features, no requests of its own
features/     map, places, history, auth, account, admin, cities: components + api hooks;
              each with a public entry index.ts
shared/api/   fetch wrapper (client.ts), query client, global error policy
shared/ui/    component kit (Button, TextField, Select, Card, Table, Dialog, Toast, ...)
shared/lib/   logger, validation rules, URL-backed settings, debounce, safe redirect
shared/test/  helpers for component tests (imported by tests only)
models/       API types (from @heatmap/contracts, generated from contracts/openapi)
styles/       design tokens, base styles, layout and feature styles
```

## Architecture approach

- **Component-based, organised by feature.** Each domain area (map, places, history, auth,
  account, admin, cities) keeps its components and its data access together. Pages only compose
  features; `shared` holds what has no domain knowledge. This is close to Feature-Sliced Design
  (app → pages → features → shared), without its full ceremony.
- **Container and presentational parts.** Pages and `api` hooks own data and side effects;
  components below them receive data and callbacks (for example `PlacesList` gets the places
  and an `onShow` callback; `MapView` gets cells and a legend).
- **Server state is not copied into client state.** Data from the API lives in the TanStack
  Query cache and is read through hooks; there is no store that mirrors it. This removes most of
  what Flux/Redux would be used for.
- **Small global client state.** Only what is truly global and not from the server (the signed-in
  session, the toasts) is in Zustand stores.
- **The URL is state too.** The city, the start point, the departure, list filters and sort
  orders live in the address, so every view can be shared, reloaded and navigated with
  back/forward.
- **Contracts first.** Request and response types come from the OpenAPI files of the services;
  a change of the API shows up as a type error in the client.
- **No micro frontends.** One team, one deployable page; a split would add build and runtime
  complexity without a benefit here.

## Modules and loading

**Feature modules.** Every folder in `features/` is a module with one public entry,
`features/<name>/index.ts`, that lists what other code may use (for example `features/places`
offers `usePlaces`, `PlacesList`, `SavePlaceForm` and the `SavedPlace` type; its sorting, rules
and query keys stay inside). Files inside a module import each other freely; everything outside,
including other features, goes through the entry. Tests sit with the module they test.

**Enforced by ESLint.** A local rule, [apps/web/eslint/boundaries.js](../apps/web/eslint/boundaries.js)
(`web/boundaries`), resolves every relative import (static, re-export and dynamic `import()`)
against the importing file and reports:

| Mistake | Example |
| --- | --- |
| an import from a higher layer | a page importing from `app/`, `shared/` importing a feature |
| a page importing another page | `HistoryPage` importing from `PlacesPage` |
| a feature used past its public entry | `import … from '../features/places/api.ts'` in a page |

The rule has its own test, [apps/web/test/boundaries.test.ts](../apps/web/test/boundaries.test.ts).
A second rule keeps server calls in the `api` modules (`no-restricted-imports`).

**Lazy routes.** [app/router.tsx](../apps/web/src/app/router.tsx) loads every page except the home
and not-found pages with `React.lazy`; each is wrapped in `Suspense` with a skeleton, inside the
layout, so the menu stays while a page loads. The map engine is split once more: the map
feature's entry exports `MapView` as a lazy component, so importing anything else from the
feature (such as `toSearch` on the places page) never loads MapLibre, and the city layout shows
"Loading the map…" while it arrives.

Chunks of the production build (`pnpm web:build`, gzip; the full table and a treemap are in the
[performance evidence](../docs/evidence/frontend-performance.md#bundle-analysis)):

| Chunk | Loaded | Size |
| --- | --- | --- |
| `index` (React DOM, query, layouts, home page) + `ui` (router, kit) + `logger` | at start | 85 + 35 + 4 kB |
| `MapPage` · `SignInPage` · `PlacesPage` · `HistoryPage` · `AccountPage` · `AdminPage` | with their route | 1 · 0.4 · 0.3 · 1.3 · 1.1 · 4 kB |
| `MapView` (MapLibre GL) | with the first city map | 297 kB |
| `hexagons.worker` (H3), `maplibre-gl-worker` | in workers on the map page | 206, 520 kB raw |

## Performance

Details and measurements: [docs/evidence/frontend-performance.md](../docs/evidence/frontend-performance.md).

- **Code splitting:** lazy pages and a lazy map engine (above); h3-js is not in the start chunk.
  The first visit of `/`, `/sign-in` or `/places` loads about 125 kB of JavaScript (gzip), none of
  it MapLibre (checked by an end-to-end test).
- **Web Worker:** the polygons of the cells and their merging for the overview are prepared in
  [hexagons.worker.ts](../apps/web/src/features/map/hexagons.worker.ts) by
  [useHexagons](../apps/web/src/features/map/useHexagons.ts): one worker per map, results kept per
  resolution, stale answers dropped, main-thread fallback where workers are missing or fail. With
  5 333 cells (measured at resolution 9, before the grid moved to 10) and a four times slower CPU the median blocking time while a map is drawn drops
  from 380 to 161 ms, and from 73 to 9 ms when zooming out.
- **Second worker for the gradient view:** the smooth heatmap
  ([gradient.ts](../apps/web/src/features/map/gradient.ts)) is built in
  [gradient.worker.ts](../apps/web/src/features/map/gradient.worker.ts) by
  [useGradient](../apps/web/src/features/map/useGradient.ts), only when the gradient view is on;
  the pixel buffer is transferred, not copied. All of Warsaw (37 300 cells, 982 × 1024 px) takes
  about 0.6 s there, off the main thread.
- **Memoisation:** `MapView` and `Legend` are memoised and the map gets a stable callback, so the
  map does not re-render with every change of the panel. Small lists are not memoised.
- **Lighthouse** (`scripts/lighthouse.sh`): home and sign-in 99–100 on desktop and mobile, the
  map 99 on desktop; the map on mobile scores 68, a justified exception (the 297 kB engine and
  the requests the map needs on simulated slow 4G).
- **Bundle report:** `pnpm web:analyze` writes a treemap to `apps/web/dist/stats.html`.

## Routes

[app/router.tsx](../apps/web/src/app/router.tsx); every route has an error boundary
(`errorElement`).

| Route | Page | Access | Layout |
| --- | --- | --- | --- |
| `/` | Home: the cities of this instance, search | everyone | site (menu on top) |
| `/cities/:code` | Map of one city; `?lat=&lon=&date=&time=` holds a shared map | everyone | city (panel + map) |
| `/sign-in` | Sign in or create an account; `?next=` where to return | everyone | site |
| `/places` | Saved places, filter by city, sort | signed in | site |
| `/history` | Maps looked at before, filter by city | signed in | site |
| `/account` | Profile, sign out, delete the account | signed in | site |
| `/admin` | Coverage, feed import, versions, activation | admins (others: 403 page) | site |
| `*` | 404 page | everyone | site |

Every page except home and 404 is loaded on first visit ([Modules and loading](#modules-and-loading)).
Guards ([app/guards.tsx](../apps/web/src/app/guards.tsx)): while the session is being restored
they show a skeleton; a signed-out visitor is sent to `/sign-in?next=<where they were>`; a user
who signs out on a protected page goes to the home page; a non-admin on `/admin` sees the 403
page. Cities are not hard-coded: `/cities/:code` accepts whatever `GET /cities` returns, and an
unknown code shows "City not found".

## State management

| Kind | Where | Holds |
| --- | --- | --- |
| Server state | TanStack Query cache ([shared/api/queryClient.ts](../apps/web/src/shared/api/queryClient.ts)) | cities, legend, saved places, history (paged), admin versions (polled during an import) and coverage, address suggestions |
| Global client state | Zustand: session ([features/auth/session.ts](../apps/web/src/features/auth/session.ts)), notifications ([shared/notifications/store.ts](../apps/web/src/shared/notifications/store.ts)) | who is signed in and why a session ended; the toasts |
| URL | React Router search params, [shared/lib/useParam.ts](../apps/web/src/shared/lib/useParam.ts) | city, start point, departure; list filters and sort orders (remembered for the tab) |
| Loaded reference data | React context ([features/cities/data.ts](../apps/web/src/features/cities/data.ts)), provided by the root layout | the cities and the legend, once loaded (`useCityData`) |
| Map state | React context per city ([features/map/MapState.tsx](../apps/web/src/features/map/MapState.tsx)) | the current start point, departure and calculation of the open city |
| Local state | `useState` in components | form fields and their errors, open dialogs, editing mode |

Query keys: `['cities']`, `['legend']`, `['geocode', city, text]`, `['coverage', city]`, and
under `['me', …]` everything that belongs to the signed-in user (`places`, `history`,
`admin`), dropped from the cache in one call when the session ends. Mutations update the cache
from the server's answer (a saved place appears on the city page and on the places page at
once); an activation refreshes versions, coverage and the cities.

**Why not Redux.** Almost all shared state comes from the server, and TanStack Query already
gives caching, de-duplication, retries, polling, pagination and loading/error flags per query.
What is left global (session, toasts) is two small stores; Zustand gives them selectors and
subscriptions without reducers, actions and boilerplate.

**The session.** The access token is kept in memory only; the refresh token is an httpOnly
cookie the page never sees. Refreshing runs one at a time in a tab and across tabs (Web Lock),
because the server revokes every session when a rotated refresh token is reused. Details:
[docs/02-architecture.md#sessions-in-the-browser-web](../docs/02-architecture.md#sessions-in-the-browser-web).

## User flows and navigation

```mermaid
flowchart TB
  home([Home · cities]) -->|pick a city| city[City map]
  city -->|search an address or click| map[Map of a start point]
  map -->|click a cell| popup[Times and ratio]
  map -->|copy the address| share[(Shared link)]
  share -.->|opened later| map

  menu{{Menu}}
  home & city --- menu
  menu --> signin[Sign in / create account]
  signin -->|returns to where you were| city
  menu --> places[Places] & history[History] & account[Account] & admin[Admin]

  places -->|show on the map| map
  history -->|open| map
  map -->|save this start point| places
  account -->|sign out or delete| home
  admin -->|not an admin| forbidden[403]

  classDef protected fill:#fff7ed,stroke:#ea580c,color:#111;
  class places,history,account,admin protected
```

Orange pages need a signed-in user; without one the guard opens sign-in and returns afterwards.

Main flows:

1. **Look at a map (anonymous).** Home → a city → type an address and pick a suggestion (or click
   the map) → the cells appear, merged into resolution 9 while the whole city is in view; zooming in shows
   the computed cells; a click on a cell shows both times and the
   ratio; "Gradient" in the legend shows the same map as a smooth heatmap (and "Hexagons" brings
   the cells back); the address bar now holds a link to this map, view included.
2. **Save a place.** Sign in (from the menu; the page returns to the city) → "Save this start
   point" → kind and name → it appears as a quick pick in the city and on the places page.
3. **Come back later.** Places → a place opens its city with that start point; History → an
   earlier map opens from the cache (or is computed again if it expired).
4. **Leave.** Account → delete → confirmation → the session ends and the data is erased in every
   service.
5. **Administer.** Admin → import a feed by its source code → the list follows the import →
   activate a validated version (confirmation dialog).

## API used by the client

All calls go to the gateway under `/api/v1` through one wrapper,
[shared/api/client.ts](../apps/web/src/shared/api/client.ts): it adds `X-Correlation-Id` and
the access token, parses JSON, turns problem responses into `ApiError` (status, problem type,
field errors, `Retry-After`, correlation id) and, on a 401 with a token, refreshes the session
once and retries. Types come from [models/types.ts](../apps/web/src/models/types.ts), generated
from [contracts/openapi/gateway.yaml](../contracts/openapi/gateway.yaml); every endpoint is
described in [docs/04-contracts.md](../docs/04-contracts.md) and can be tried in Swagger UI at
[dasiah.app/api/docs](https://dasiah.app/api/docs).

| Method and path | Used by | Request → response |
| --- | --- | --- |
| GET `/cities` | `useCitiesQuery` | → `{ items: City[] }` |
| GET `/legend` | `useLegendQuery` | → `{ items: LegendClass[] }` |
| GET `/geocode?city=&q=` | `useGeocode` | → `{ items: GeocodeCandidate[] }` (up to 5) |
| POST `/calculations` | `runCalculation` | `CalculationRequest` → `Calculation` (`201` computed, `200` cached, `202` running) |
| GET `/calculations/{id}` | `runCalculation`, `loadCalculation` (polling) | → `Calculation` |
| GET `/calculations/{id}/results` | `runCalculation`, `loadCalculation` | → `CalculationResults` |
| POST `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | session | `{ email, password, displayName? }` → `TokenResponse` (refresh token as cookie) |
| GET, PATCH, DELETE `/users/me` | session, account | → `UserProfile`; `{ displayName }` → `UserProfile`; → `204` |
| GET, POST `/places`; PATCH, DELETE `/places/{id}` | `usePlaces` | → `{ items: SavedPlace[] }`; `CreatePlaceRequest` → `SavedPlace`; `UpdatePlaceRequest` → `SavedPlace`; → `204` |
| GET `/history?limit=&cursor=` | `useHistory` (infinite) | → `{ items: HistoryEntry[], nextCursor }` |
| GET `/admin/feed-versions?status=&source=` | `useFeedVersions` | → `{ items: FeedVersion[] }` |
| POST `/admin/feed-sources/{code}/import` | `useImportFeed` | → `ImportAccepted` |
| POST `/admin/feed-versions/{id}/activate` | `useActivateVersion` | → `FeedVersion` |
| GET `/cities/{code}/coverage` | `useCoverage` | → `CityCoverage` (`404` without a timetable) |

Examples (bodies shortened):

```http
POST /api/v1/calculations
{ "cityCode": "waw", "origin": { "lat": 52.2002, "lon": 21.0302 }, "windowMinutes": 0 }

201 Created
{ "calculationId": "c0f3…", "status": "done", "cityCode": "waw", "originH3": "8a1f5226d2f7fff",
  "date": "2026-11-24", "time": "08:00", "cellCount": 5333, "durationMs": 640, … }
```

```http
GET /api/v1/calculations/c0f3…/results

200 OK
{ "calculationId": "c0f3…", "resolution": 9,
  "cells": [ { "h3": "891f5226d2fffff", "transitS": 1320, "carS": 780, "ratio": 1.69, "class": "fair" } ] }
```

```http
POST /api/v1/places
{ "kind": "home", "label": "Home", "addressText": "Alpha Square 1, Testville",
  "cityCode": "waw", "location": { "lat": 52.2001, "lon": 21.0003 } }

409 Conflict  (application/problem+json)
{ "type": "/problems/duplicate-label", "title": "Conflict", "status": 409,
  "detail": "A saved place with this label already exists.", "correlationId": "…" }
```

## Errors, loading and logging

- **Error boundaries.** `RouteError` is the router's `errorElement` (a failed page keeps the
  menu); `AppErrorBoundary` wraps the whole application. Both show what to do and a reference
  instead of a blank page ([app/ErrorBoundary.tsx](../apps/web/src/app/ErrorBoundary.tsx)).
- **Where an error is shown** ([shared/api/errorPolicy.ts](../apps/web/src/shared/api/errorPolicy.ts)):

  | Error | Shown as |
  | --- | --- |
  | 400 with field errors, 409 duplicate name | message at the field |
  | 400, 404, 409, 422 otherwise | message in the form or view |
  | 401 | the session refreshes once and retries; if the server ended the session: toast "sign in again" |
  | 403 | 403 page for `/admin`; toast for an API call |
  | 404 route, unknown city | 404 page, "City not found" |
  | 429 | toast with the wait time |
  | 5xx, no connection | toast with the reference (the request's correlation id, also in the server logs) |

- **Loading.** Skeletons for every load (root data, session check, lists, admin); a spinner with
  elapsed seconds while a map is computed; buttons show a spinner and block repeated clicks.
- **Logging.** [shared/lib/logger.ts](../apps/web/src/shared/lib/logger.ts): levels (all in
  development, warnings and errors in a production build); every failed request is logged with
  method, path, status and correlation id; render errors with their reference.

## Forms and lists

- **Forms** are controlled components with field rules
  ([shared/lib/validation.ts](../apps/web/src/shared/lib/validation.ts) plus a rules module next
  to each form): sign-in and registration, save and rename a place, profile name, feed import.
  Invalid input is not sent; the message appears under the field and the field is marked
  `aria-invalid`; after the first attempt fields are checked while typing.
- **Lists and tables:** saved places, history (paged), feed versions, coverage table.
- **Search, filter, sort:** address search, city search on the home page; filter by city
  (places, history), by status and source (versions); sort places by newest, name or city and
  versions by newest, oldest or status. Settings stay in the URL and survive navigation and
  reloads.

## Components and styles

- **Own component kit** in [shared/ui/](../apps/web/src/shared/ui/): Button and ButtonLink,
  TextField, Select, Checkbox, Card, Badge, Tabs, Table, Skeleton, Toast/Toaster, Dialog,
  PageTitle. Every
  screen is built from it; no external UI library.
- **Layout components:** `SiteLayout` (menu + page) and `CityLayout` (panel + map) in
  [app/](../apps/web/src/app/).
- **CSS architecture:** design tokens (colours, spacing, radii, type, elevation) as CSS variables
  in [styles/tokens.css](../apps/web/src/styles/tokens.css), with a light and a dark set; no
  colour is written outside that file; base styles in `styles/base.css`;
  each kit component has its own CSS file with `ui-` prefixed classes; layouts and feature
  styles in `styles/index.css`. Responsive: below 768 px the city view stacks the map over the
  panel and the menus wrap.
- **Inline styles, the justified exceptions:** the colour swatches of the legend (map legend and
  home page) take their colour from the API (`GET /legend`), so a fixed class cannot describe
  them, and so do the stops of the continuous scale in the gradient view, whose ticks are placed
  by the number of classes; the map's cursor is set through MapLibre's API on its canvas. Nothing else uses inline
  styles (the class chart colours its bars with SVG `fill` attributes). `index.html` has one
  inline script: it sets the theme before the first paint.
- **Accessibility basics:** labels tied to every field, errors announced, `aria-current` in the
  menu, keyboard tabs, native modal dialogs, a live region for toasts, reduced motion honoured.

## Theme, accessibility, chart

- **Light and dark theme.** The menu's theme button cycles system → light → dark
  ([app/ThemeToggle.tsx](../apps/web/src/app/ThemeToggle.tsx)); the choice is kept in
  `localStorage`, "system" follows the operating system and changes with it
  ([shared/lib/theme.ts](../apps/web/src/shared/lib/theme.ts)). The theme is an attribute on
  `<html>` (`data-theme`), set by a small script in `index.html` before the first paint, so the
  page never flashes in the wrong colours; the dark set of tokens redefines only colours. The
  basemap follows: OpenFreeMap Positron or Dark (`VITE_MAP_STYLE_URL`, `VITE_MAP_STYLE_URL_DARK`);
  on a switch the map swaps its style and carries the cells over (`transformStyle`), and
  MapLibre's controls and popups take the theme's colours.
- **Keyboard.** "Skip to content" is the first stop on every page. The address box is a
  WAI-ARIA combobox: Down/Up move through the suggestions (`aria-activedescendant`, the focus
  stays in the box), Enter picks, Escape closes. Lists, tables and the city buttons are native
  buttons and links, reachable with Tab.
- **Focus after navigation.** Every page has one `<h1>` ([PageTitle](../apps/web/src/shared/ui/PageTitle.tsx);
  hidden where the design shows no title) that also sets the document title
  ("Saved places · Transit Heatmap"). After a move to another page (not on the first load, not
  when only filters in the address change) the router asks for focus and the new page's heading
  takes it, also for lazily loaded pages, so screen readers announce the new page and Tab
  continues from there.
- **Contrast and axe.** [tests/e2e/src/accessibility.spec.ts](../tests/e2e/src/accessibility.spec.ts)
  runs axe (WCAG 2.1 A and AA, including colour contrast, plus axe's best practices) on home,
  sign-in, a computed city map, 404, places, history, account and admin, in both themes; the
  muted text colour was darkened to pass it (at least 5.2:1 on every light surface). The same
  file walks the main flow with the keyboard only.
- **Class chart.** Below the legend,
  [ClassChart](../apps/web/src/features/map/ClassChart.tsx) shows how the cells of the current
  map split over the legend classes: one bar per class in legend order and the map's colours,
  scaled to the largest class, with the count and the share written beside every bar (the pale
  yellow and light green bars are below 3:1 against a white panel, so the numbers carry the
  reading, not the colour). It is an ordered list whose items read as text; the bars are hidden
  from screen readers.

## Tests

| Kind | What | Where |
| --- | --- | --- |
| Unit | ESLint boundary rule, theme (system, choice, storage), class shares, hexagon worker hook (cache, stale answers, fallback), API client and polling, session (refresh once, no overlapping refreshes), hexagon merging and legend classes, gradient image (colour scale, smoothing, empty cells), URL state (including the view), validation rules, sorting, error policy and query cache, logger | `*.test.ts` next to the code |
| Component (Testing Library, jsdom) | address search with the keyboard (combobox), page title and focus, sign-in/registration form, places list (sort, filter, delete dialog, rename conflict), route guards (session check, sign-in and return, 403, 404), home page, error boundaries | `*.test.tsx`; helpers in [shared/test/render.tsx](../apps/web/src/shared/test/render.tsx) |
| End to end (Playwright) | map, account, admin, routes and navigation, accessibility (axe on every page in both themes, keyboard-only flow), performance (main-thread blocking with and without the worker; no map engine on sign-in and places) against the full stack | [tests/e2e/](../tests/e2e/) |

`pnpm test` runs unit and component tests; `pnpm e2e:up && pnpm e2e` the end-to-end suite.

## Tech stack and why

| Choice | Why | Considered |
| --- | --- | --- |
| **React 19** | Component model fits a map page with many independent panels; the largest ecosystem for maps (MapLibre bindings, h3), testing and hiring; the team knows it | Vue 3, Angular (more structure built in, but heavier for one map-centred page) |
| **TypeScript, strict** | Types generated from the OpenAPI contracts catch API changes at build time | — |
| **Vite** | Fast dev server with module reload, simple proxy to the gateway, production build with code splitting | Webpack, Create React App (deprecated) |
| **React Router** | The standard router for React; nested routes give the two layouts and per-route error boundaries | TanStack Router |
| **TanStack Query** | Server state is most of the state: caching, de-duplication, retries, polling, infinite lists and loading/error flags without hand-written reducers | Redux Toolkit Query, SWR |
| **Zustand** | The little global client state (session, toasts) as small stores with selectors; usable outside React (the session refresh) | Redux Toolkit (too much ceremony for two stores), React context |
| **Own component kit** | A small, consistent set that matches the map design and keeps the bundle small; full control over accessibility | Material UI, Ant Design (large, a look of their own) |
| **MapLibre GL + OpenFreeMap** | Open-source vector maps, free tiles without a key, WebGL performance for thousands of hexagons | Leaflet (raster, slower with many polygons), Mapbox (paid key) |
| **h3-js** | The same H3 grid as the server; hexagons built and merged in the browser | — |
| **Vitest, Testing Library, Playwright** | Same test runner as the services; tests through what the user sees; real browser for end-to-end | Jest, Cypress |
| **ESLint, Prettier** | One style; react-hooks rules; a rule that keeps server calls in the api layer | — |
