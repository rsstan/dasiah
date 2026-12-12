# 5. Algorithms and data pipeline

Offline part (per feed version, `transit-data`): steps 1 to 4.
Online part (per request, `accessibility`): steps 5 to 9.

## 1. GTFS import (`transit-data`)

1. Insert `feed_versions` (`downloading`) and answer; everything else runs in the background.
   Download the zip from `feed_sources.url` (retry). Compute SHA-256. If `(feed_source_id, sha256)`
   was imported before, the new version ends as `failed`: nothing new.
2. Store the zip in object storage under `raw/<source>/<sha256>.zip`; `downloaded`.
3. Stream each needed file (`agency`, `routes`, `stops`, `trips`, `stop_times`, `calendar`,
   `calendar_dates`, `frequencies`) into its `transit_staging` table with `COPY ... FROM STDIN`, selecting
   only the staged columns by header name and adding `feed_version_id`. Missing optional files
   (`calendar` or `calendar_dates`, `frequencies`) are fine. Strip the UTF-8 BOM. Set status `staged`.
4. In one transaction: `CALL transit.promote_feed(id)`, `CALL transit.rebuild_transfers(id)`,
   `CALL transit.rebuild_hex_stop_access(id)`. On error: roll back, set `failed` with the message.
5. Activation is a separate admin action (`CALL transit.activate_feed(id)`).

Checks done by `promote_feed`: every staged trip and stop_time lands in core (no unknown
references), at least one service date, typed conversion of times and coordinates. Extra checks
in the service before promotion: stops more than 1 500 m outside the city boundary and trips
with fewer than two stop_times are logged as warnings; the import fails when more than
`MAX_STOPS_OUTSIDE_SHARE` (default 100 %: never, a warning is logged) of the stops are outside (wrong feed for the city).

Implementation (`services/transit-data/src/import/`): download with redirects, retries for
network errors and 5xx, optional size limit (`MAX_DOWNLOAD_BYTES`, 0 = none), SHA-256 computed while
writing; a failed attempt of the same archive is replaced.
Files are streamed from the zip (yauzl) through a CSV parser into `COPY ... FROM STDIN`; the
promotion transaction sets `statement_timeout` (`IMPORT_STATEMENT_TIMEOUT_MS`, 0 = none) and
`work_mem`. Imports use their own connections without time limits. Versions left `downloading`/`downloaded`/`staged` by a restart are marked `failed` at start-up.
Timings per stage (`copy_ms`, `checks_ms`, `promote_ms`) and core row counts are logged in the
"feed validated" line. Outside the API: `pnpm transit:import --source <code> (--file <zip> |
--download) [--activate]`.

Notes:

- GTFS times may exceed `24:00:00`; they are stored as seconds from the start of the service day.
- Rows of `stops.txt` with `location_type` other than empty or 0 are stations or entrances and
  are skipped.
- Extended route types (100 to 1700; Vilnius uses 800 for trolleybuses) are in the reference data.
- Frequency-based trips (`frequencies.txt`; the Warsaw metro M1 and M2 are given only this way):
  the trip in `trips.txt` is a template whose stop times give only the running times. For each
  row `start_time`, `end_time`, `headway_secs`, `promote_feed` creates trips departing at
  `start_time + k x headway_secs` (before `end_time`), gtfs id `<template>@<departure seconds>`,
  with the template's stop times shifted, and removes the template. `exact_times = 0` ("about
  every N seconds") is expanded the same way. Rows with an unknown trip, a headway of 0 or an
  empty period fail the import. Before this was implemented (decision 2026-12-08) the metro ran
  only from 00:00 to 00:39, so daytime maps went by bus and tram.
- `promote_feed` refreshes planner statistics (`transit.analyze_feed_tables()`) after staging and
  before the stop_times step, and the importer does again at the end: without them the planner
  misjudges freshly inserted rows (see `docs/evidence/import.md`).
- Check each publisher's page for the feed URL, update frequency and licence before the first
  import and record the licence in `feed_sources.license`.

## 2. Hexagon grid

Per city, once (and when the boundary or the resolution changes): `polygonToCells(bounds,
h3_resolution)` with h3-js for
every polygon of the boundary (a Polygon or a MultiPolygon), insert into `transit.hex_cells` with
`cellToLatLng` as centroid; the boundary is stored in `cities.bounds` as a MultiPolygon (made
valid with `ST_MakeValid`).

- **Preset city:** Warsaw, OSM relation 336075, fetched through Nominatim and simplified to 0.0003
  degrees, in `db/seed/reference/boundaries/waw.geojson` (ODbL). Command:
  `pnpm transit:grid --city waw`.
- **Cities added by the admin** (`POST /admin/cities`): the boundary comes from Nominatim
  (`/search?featureType=settlement&polygon_geojson=1&polygon_threshold=0.0005`, at most one
  request per second by its usage policy); the admin checks it on a map, and the grid is built in
  the same request. A boundary whose area gives more than `MAX_GRID_CELLS` cells (default 80 000;
  a region, not a city) is refused from its area first, before any cell is computed.

**Resolution:** 10 for every city (decision of 2026-12-07; before: 9), the default of
`cities.h3_resolution`. A cell has an edge of about 76 m and about 0.015 km² (0.0138 km² at these
latitudes).

- `infra/compose/init.sh` (run by db-init on every start) rebuilds the grid of each city whose
  cells are not at its resolution, from the boundary file or the stored boundary.

Size at resolution 10: Warsaw 37 320 cells, Vilnius 30 388 (at resolution 9 it was 5 333 and
4 339). The command also recomputes the access stops of the city's validated and
active feed versions; `mv_city_coverage` shows the new grid after the next activation (only the
view owner may refresh it, which `activate_feed` does).

## 3. Access stops and transfers (SQL procedures)

- `rebuild_hex_stop_access`: for every cell, every stop within the walking radius of the
  fastest mode that serves it, plus the 5 nearest stops within 1 500 m of the centroid (so
  sparse areas keep their access), `walk_s = ceil(distance x 1.3 / 1.389)`. The radius is
  reference data per route type (`route_types.walk_radius_m`): metro and rail 1 000 m, tram
  700 m, bus, trolleybus and the rest 500 m; a stop served by several modes takes the largest.
  Only the 5 nearest stops were kept before: at a hub with dozens of stop poles they were a few
  night bus poles and one platform, so the metro and the day lines a few hundred metres away
  were missing and hubs looked hard to reach (Dworzec Centralny, decision 2026-12-07).
  The origin side (section 6) takes every stop within 1 000 m.
- `rebuild_transfers`: stop pairs within 300 m, same formula, both directions.
- A cell with no row in `hex_stop_access` has no transit access.

The walking model (factor 1.3, 5 km/h) exists in two places that must match:
`transit.walk_seconds()` and `walkSeconds()` in `packages/common`.

## 4. Timetable artifact (`transit-data` -> `accessibility`)

`GET /internal/feed-versions/{id}/timetable?date=D` returns gzip JSON for the trips whose service
runs on `D`, plus trips of `D-1` that are still running after midnight (times of `D-1` minus
86 400).

```json
{ "version": 1, "feedVersionId": 12, "date": "2026-12-02",
  "stops": [ { "id": 17, "lat": 52.23, "lon": 21.01 } ],
  "transfers": [ [17, 18, 95] ],
  "patterns": [ { "routeId": 4, "stops": [17, 21, 30],
                  "trips": [ [28800, 28800, 29100, 29160, 29520, 29520] ] } ] }
```

A pattern is a group of trips of one route with exactly the same stop sequence. Each trip is a
flat array `[arr0, dep0, arr1, dep1, ...]`. Trips inside a pattern are sorted by departure at
the first stop; if two trips of a pattern overtake each other, split them into separate
patterns (RAPTOR requires non-overtaking trips). Built with one SQL query per date and cached
in storage by `(feedVersionId, date)` (`artifacts/<id>/timetable-<date>.json.gz`, strong `ETag`
from the content hash, `304` on `If-None-Match`, one build at a time per artifact). The query
aggregates each trip's stop times into arrays, so a city-size feed comes back as tens of
thousands of rows, not millions. It reads most of a feed's `stop_times`, so a sequential
scan is expected; the transaction sets `SET LOCAL work_mem = '64MB'` so the sort stays in memory
(`docs/db/query-plans.md`).

## 5. Origin

Snap the requested point to its H3 resolution-10 cell and use the cell centre as the origin.
This is the cache key and keeps exact addresses out of the database. Reject origins outside the
city bounds.

## 6. Transit times: RAPTOR (`accessibility`)

Loading (`services/accessibility/src/timetables/`): at start-up the active feed of every city in
`CITIES` and its hex access are fetched from transit-data; on `transit.feed.activated.v1` the new
snapshot is built completely, recorded in `feed_snapshots` (same transaction as the inbox row) and,
after the commit, swapped in with one assignment; a failed load leaves the previous snapshot serving and the
message is retried. Readiness requires at least one loaded city.

In-memory structures per `(feedVersionId, date)`, typed arrays, built once and kept in an LRU:

- `patternStops`, `patternStopTimes` (flattened), offsets per pattern;
- `stopPatterns`: for each stop, the patterns serving it and the position in each;
- `transfers` adjacency per stop;
- a spatial grid over stops for "stops within radius".

Query (one-to-all, earliest arrival), departure time `τ`:

1. Access: stops within 1 000 m of the origin, `arr[s] = τ + walkSeconds(dist)`. Mark them.
2. Round `k = 1..K` (K = 5, at most 4 transfers):
   - collect patterns through marked stops, with the earliest marked position of each;
   - scan each collected pattern from that position: keep the current trip; at each stop, if
     the trip improves `arr[stop]`, update and mark; if `arrPrev[stop]` is earlier than the
     current trip's departure there, try to catch an earlier trip (binary search over trips
     by departure at this position; boarding requires `dep >= arrPrev[stop]`);
   - relax transfers from stops improved in this round (one hop, not chained);
   - stop when nothing was marked.
3. Output `arr[stop]` for every stop. Prune with a horizon of `τ + 7 200 s`.

Cell time for destination cell `c`:

```
transit(c) = min over access stops s of c ( arr[s] + walk_s(c, s) ) - τ
walk(c)    = walkSeconds(haversine(origin, centroid(c)))
t_transit(c) = min(transit(c), walk(c))          # walking wins for nearby cells
```

`t_transit` is `null` when it exceeds 7 200 s (class `unreachable`); cells without access stops
get `has_stop = false` (class `no_transit`) unless walking alone is within 1 800 s.

Departure window (`window_s > 0`): run the query for departures every 300 s inside the window
and store the median per cell. This removes the "just missed the bus" noise; default stays 0
until performance is measured.

Tests for RAPTOR are written against `fixtures/gtfs/testville` with hand-computed answers:
direct trip, one transfer at the same stop, transfer on foot, a faster trip that requires
waiting, trip past midnight, unreachable stop, origin next to the destination.

## 7. Car times: OSRM

- The server of a city, in this order (`services/accessibility/src/car/routing.ts`): the one the
  admin set (`accessibility.car_routing`), the configured own server (`OSRM_URLS`, e.g.
  `waw=http://osrm-waw:5000`), the default server (`OSRM_DEFAULT_URL`, the public demo server in
  production, paced to one request at a time and one per second); with none, maps of the city
  answer 503 `car-routing-unavailable`.
- An own server: MLD pipeline (`osrm-extract` with the car profile, `osrm-partition`,
  `osrm-customize`) from a Geofabrik extract (`infra/osrm/build.sh`). Start `osrm-routed` with
  `--max-table-size` at least 1 001.
- Request `table/v1/driving/{origin};{destinations}?sources=0&annotations=duration` in chunks
  of at most 500 destinations (polyline-encoded coordinates keep the URL short), a few chunks in
  parallel, each behind timeout, retry and circuit breaker.
- Destinations are fixed per city (cell centroids), so the encoded chunks are prepared once.
- `car_s = round(duration x CAR_TIME_FACTOR x traffic(hour)) + CAR_OVERHEAD_S`. `null` from
  OSRM stays `null`. Durations below 60 s are raised to 60 s so the ratio is defined.
  - OSRM answers free-flow times: no traffic, no parking, the car waiting at the door. Next to
    them every trip on foot and by transit looked two to five times slower, even by metro
    (decision 2026-12-08, docs/plan.md B.5e).
  - `traffic(hour)`: factor of the departure hour (the middle of the window), configured as
    `CAR_TRAFFIC` (`services/accessibility/src/car/traffic.ts`). Default for Warsaw, from the
    TomTom Traffic Index 2025 (congestion level = extra travel time over free flow): morning
    rush hour 72.3 % -> 1.7 from 07 to 10; evening rush hour 1.8 from 15 to 19 (an assumption:
    slightly above the morning, TomTom's evening figure was not used); the average over the whole week is 51.3 % including nights and
    weekends, so working-day daytime is higher -> 1.5 from 10 to 15; shoulders 06 to 07 and 19
    to 22 -> 1.3; night 22 to 06 -> 1.0. The values are rounded estimates, not measurements
    per hour; one profile is used for every day of the week (maps default to a working day).
    Cross-check against absolute times: on dasiah.app OSRM drives about 41 km/h in Warsaw
    (median over cells 8-12 km from three origins, road length 1.3 x straight line), so 10 km
    take about 14.5 min; TomTom gives 24 min 23 s on average and 27 min 31 s in the morning
    rush hour, i.e. 1.7 and 1.9 times OSRM. The default factors do not overstate traffic.
  - `CAR_OVERHEAD_S` (default 300 s): walking to the car, searching for a parking place and
    walking from it. Measured parking search in large city centres is about 2 min (GPS study,
    Transportation Research Part A 183, 2024); about 3 min of walking at both ends complete it.
    One value for the whole city; a larger one for the centre would need a zone layer.
  - `CAR_TIME_FACTOR` (default 1.0) scales every car time, e.g. for a city whose OSRM speeds
    are known to be too high.
- If any chunk fails after retries the calculation fails; partial maps are not stored.

## 8. Ratio and class

Stored: `transit_s`, `car_s`, `has_stop`. Derived by `v_calculation_results`:
`ratio = round(transit_s / car_s, 2)` and the legend class from `ratio_classes`.

| Class | Ratio | Label |
| --- | --- | --- |
| excellent | below 1.0 | Transit faster than a car |
| good | 1.0 to 1.3 | About as fast as a car |
| fair | 1.3 to 1.7 | Noticeably slower |
| poor | 1.7 to 2.5 | About twice as slow |
| very_poor | 2.5 and more | Two and a half times slower or worse |

The thresholds were 1.2 / 1.6 / 2 / 3 until the car time included traffic and parking; then most
of a daytime map was dark green (Dworzec Centralny, weekday: 48 % at 08:00), although transit
was 20 to 35 % slower than the car there. With the thresholds above the same maps spread over the
classes: 08:00 excellent 12 %, good 57 %, fair 30 %; 12:00 5 %, 36 %, 51 %; 23:00 mostly poor
(decision 2026-12-08). Classes are derived, so stored maps follow a threshold change at once;
the Redis keys of the legend and of results carry a version (`LEGEND_VERSION` in
`services/accessibility/src/http/routes.ts`) that changes with the thresholds. Changing the walking model, K, the horizon, the car factors or the grid
resolution changes the stored times and requires bumping `ALGO_VERSION` (3 since the grid moved to resolution 10, 4 since access stops depend on
the mode, 5 since the car time includes traffic and parking).

## 9. Caching and clean-up

- Cache key: `(feed_version_id, origin_h3, service_date, departure_s, window_s, algo_version)`.
- Flow: look up `done` row -> return. Otherwise insert a `running` row; a unique-violation
  means someone else is computing it -> `202`. The key is taken before waiting for a bulkhead
  slot (`MAX_PARALLEL_CALCS` running, `MAX_QUEUED_CALCS` waiting), so identical requests get
  `202` rather than `503`; a rejected request is marked `failed` (`busy`) and answered `503`.
  On success insert results, set `done` and write `accessibility.calculation.completed.v1` in
  one transaction; on failure set `failed` with `error_code` (`osrm_unavailable`,
  `timetable_unavailable`, `busy`, `internal_error`). A signed-in user's cache hit also writes the
  event (`cacheHit: true`) so the history records it.
- The computation starts from the centre of the origin's resolution-10 cell; RAPTOR and the OSRM
  table run concurrently.
- `expires_at` = now + 24 h. A timer calls `accessibility.purge_expired()` every 10 minutes. On
  start-up, `running` rows older than the request timeout are set to `failed`.

## 10. Map rendering (`web`)

- Cells arrive as H3 indexes; polygons are built in the browser with `cellToBoundary` and drawn
  as one MapLibre `fill` layer coloured by class, placed below the basemap's first label layer so
  street and place names stay readable (`apps/web/src/map/`).
- Zoom levels: two only. In the overview, when the map is zoomed out so far that the whole city
  fits with a 20 px margin (the zoom `cameraForBounds` gives for the city's bounds, plus 0.25),
  the cells are merged into resolution 9 (`cellToParent`); any zoom further in shows the computed
  cells of resolution 10 (never finer than the data). A merged cell takes the median ratio, transit and car time of
  its children that have a value and is classified with the legend (`minRatio` inclusive,
  `maxRatio` exclusive); if no child has a ratio it takes the most frequent special class
  (`unreachable` or `no_transit`), ties broken by legend order.
- Smoothed look: faint white outline, opacity falling from 0.72 at zoom 9 to 0.5 at zoom 15.
- Gradient view (switch in the legend, `view=gradient` in the query string): the same result
  cells drawn as a smooth heatmap, without a new calculation (`apps/web/src/features/map/gradient.ts`,
  in its own Web Worker). The resolution-10 cells are written at the pixel of their centre on a
  grid of 1024 px (longer side) spaced evenly in Web Mercator over the city's bounds, and
  smoothed by normalised convolution: the blurred sum of `ln(ratio)` divided by the blurred count
  of cells with a ratio (three box blurs, close to a Gaussian with sigma 150 m). So cells without
  a ratio do not pull the colour, and 0.8 and 1.25 are equally far from 1. The colour comes from a
  continuous scale through the legend colours, each placed in the middle of its class (an open
  class at 1.15 times its lower bound), so a value inside a class keeps the class colour and only
  changes it smoothly near a boundary. Areas whose cells have no ratio are drawn in light grey,
  mixed in by their share; the image fades out where the grid ends. It is a MapLibre `image`
  source below the cells; the cells stay as a transparent layer, so a click still opens the popup
  with the exact times of the cell under the pointer. For all of Warsaw (37 300 cells) the image
  takes about 0.6 s in the worker.
- Clicking a cell opens a popup with both times, the ratio and, for merged cells, how many cells
  the median covers; clicking outside the cells (or "Start here") picks a new start point.
- Every city has its route `/cities/<code>` (the home page `/` lists the cities of the instance,
  from `GET /cities`); the start point (rounded to 4 decimals, about 10 m; never the address
  text) and the departure are kept in its query string, so a map can be shared and reloaded.
  Links of the earlier format `/?city=<code>&lat=..` are forwarded to the city route.
- Layout: side panel and map on screens 768 px and wider; below that the map takes the top half
  and the panel scrolls underneath, with "Full map" folding the panel down to its header and the
  status line. Inputs use 16 px text (no zoom on focus in iOS), buttons are at least 40 px high.
- Basemap: OpenFreeMap Positron vector tiles (no key); its sources carry the OpenFreeMap,
  OpenMapTiles and OpenStreetMap attribution, which the map shows.
