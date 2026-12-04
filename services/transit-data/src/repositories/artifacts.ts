// Read side of the artifacts served to accessibility (docs/05-algorithms.md#4): the trips of one
// service date with their stop times, stops, transfers, and the access stops of every cell.
import type { Database } from '@heatmap/common';
import { asc, eq, sql } from 'drizzle-orm';
import { stops, transfers } from './schema.ts';

export interface TripRow {
  readonly route_id: number;
  readonly stops: number[];
  readonly arr: number[];
  readonly dep: number[];
}

/**
 * Trips running on `date`, plus trips of the previous day still running after midnight (times
 * minus 86 400), each with its stops and times in stop order. Reads most of a feed's stop_times:
 * a sequential scan is expected (docs/db/query-plans.md); call inside a transaction, the
 * settings are local to it.
 */
export async function findTripsOfDate(db: Database, feedVersionId: number, date: string): Promise<TripRow[]> {
  await db.execute(sql`SELECT set_config('statement_timeout', '300000', true), set_config('work_mem', '128MB', true)`);
  const id = feedVersionId;
  const result = await db.execute<Record<string, unknown>>(sql`
    WITH day_trips AS (
      SELECT t.trip_id, t.route_id, 0 AS shift
        FROM transit.service_dates sd
        JOIN transit.trips t ON t.feed_version_id = sd.feed_version_id AND t.service_id = sd.service_id
       WHERE sd.feed_version_id = ${id} AND sd.service_date = ${date}::date
      UNION ALL
      SELECT t.trip_id, t.route_id, -86400
        FROM transit.service_dates sd
        JOIN transit.trips t ON t.feed_version_id = sd.feed_version_id AND t.service_id = sd.service_id
       WHERE sd.feed_version_id = ${id} AND sd.service_date = ${date}::date - 1
         AND EXISTS (SELECT 1 FROM transit.stop_times x
                      WHERE x.feed_version_id = ${id} AND x.trip_id = t.trip_id AND x.arrival_s >= 86400))
    SELECT d.route_id,
           array_agg(st.stop_id ORDER BY st.stop_sequence) AS stops,
           array_agg(st.arrival_s + d.shift ORDER BY st.stop_sequence) AS arr,
           array_agg(st.departure_s + d.shift ORDER BY st.stop_sequence) AS dep
      FROM day_trips d
      JOIN transit.stop_times st ON st.feed_version_id = ${id} AND st.trip_id = d.trip_id
     GROUP BY d.trip_id, d.route_id, d.shift`);
  return result.rows as unknown as TripRow[];
}

/** Stops of a feed version with coordinates rounded to 6 decimals, by id. */
export function findStops(db: Database, feedVersionId: number) {
  return db
    .select({
      id: stops.stopId,
      lat: sql<number>`round(ST_Y(${stops.geom}::geometry)::numeric, 6)::float8`,
      lon: sql<number>`round(ST_X(${stops.geom}::geometry)::numeric, 6)::float8`,
    })
    .from(stops)
    .where(eq(stops.feedVersionId, feedVersionId))
    .orderBy(asc(stops.stopId));
}

export function findTransfers(db: Database, feedVersionId: number) {
  return db
    .select({ from: transfers.fromStopId, to: transfers.toStopId, walkS: transfers.walkS })
    .from(transfers)
    .where(eq(transfers.feedVersionId, feedVersionId))
    .orderBy(asc(transfers.fromStopId), asc(transfers.toStopId));
}

export interface HexAccessRow {
  readonly city_code: string;
  readonly timezone: string;
  readonly resolution: number;
  readonly h3: string;
  readonly lat: number;
  readonly lon: number;
  readonly stops: number[];
  readonly walks: number[];
}

/** Every cell of the feed's city with its centroid and access stops (nearest first). */
export async function findHexAccess(db: Database, feedVersionId: number): Promise<HexAccessRow[]> {
  const result = await db.execute<Record<string, unknown>>(sql`
    SELECT c.code AS city_code, c.timezone, c.h3_resolution AS resolution, h.h3_index AS h3,
           round(ST_Y(h.centroid::geometry)::numeric, 6)::float8 AS lat,
           round(ST_X(h.centroid::geometry)::numeric, 6)::float8 AS lon,
           coalesce(array_agg(a.stop_id ORDER BY a.walk_s, a.stop_id) FILTER (WHERE a.stop_id IS NOT NULL), '{}') AS stops,
           coalesce(array_agg(a.walk_s ORDER BY a.walk_s, a.stop_id) FILTER (WHERE a.stop_id IS NOT NULL), '{}') AS walks
      FROM transit.feed_versions v
      JOIN transit.feed_sources s ON s.feed_source_id = v.feed_source_id
      JOIN transit.cities c ON c.city_id = s.city_id
      JOIN transit.hex_cells h ON h.city_id = c.city_id
      LEFT JOIN transit.hex_stop_access a ON a.feed_version_id = v.feed_version_id AND a.h3_index = h.h3_index
     WHERE v.feed_version_id = ${feedVersionId}
     GROUP BY c.code, c.timezone, c.h3_resolution, h.h3_index, h.centroid
     ORDER BY h.h3_index`);
  return result.rows as unknown as HexAccessRow[];
}
