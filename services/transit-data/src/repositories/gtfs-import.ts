// SQL of the GTFS import (docs/05-algorithms.md#1): the staging layer (COPY), quality checks on
// staging, promotion to the core tables. The heavy work runs in database procedures; this module
// only calls them.
import type { Database, PoolClient } from '@heatmap/common';
import { sql } from 'drizzle-orm';
import { from as copyFrom, type CopyStreamQuery } from 'pg-copy-streams';
import { STAGED_FILES, type StagingTable } from './schema.ts';

const STAGING_TABLES = Object.values(STAGED_FILES);

/** A setting for the rest of the current transaction. */
export async function setLocal(db: Database, name: 'statement_timeout' | 'work_mem', value: string): Promise<void> {
  await db.execute(sql`SELECT set_config(${name}, ${value}, true)`);
}

/** Columns of a staging table, except feed_version_id, in table order. */
export async function stagingColumns(client: PoolClient, table: StagingTable): Promise<string[]> {
  const { rows } = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'transit_staging' AND table_name = $1 AND column_name <> 'feed_version_id'
      ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

/** A COPY ... FROM STDIN (CSV) into a staging table; write the lines into the returned stream. */
export function copyIntoStaging(client: PoolClient, table: StagingTable, columns: readonly string[]): CopyStreamQuery {
  return client.query(
    copyFrom(`COPY transit_staging.${table} (feed_version_id, ${columns.join(', ')}) FROM STDIN WITH (FORMAT csv)`),
  );
}

/** Removes the staging rows of a version. */
export async function clearStaging(db: Database, feedVersionId: number): Promise<void> {
  for (const table of STAGING_TABLES) {
    await db.execute(sql`DELETE FROM ${sql.identifier('transit_staging')}.${sql.identifier(table)}
                          WHERE feed_version_id = ${feedVersionId}`);
  }
}

export interface StagingCheck {
  /** Stops (location_type 0) of the feed. */
  readonly stops: number;
  /** Stops more than 1.5 km outside the city bounds. */
  readonly outside: number;
  /** Trips with fewer than two stop times. */
  readonly shortTrips: number;
}

export async function checkStaging(db: Database, feedVersionId: number, cityId: number): Promise<StagingCheck> {
  const result = await db.execute<{ stops: number; outside: number; short_trips: number }>(sql`
    SELECT
      (SELECT count(*) FROM transit_staging.stops s WHERE s.feed_version_id = ${feedVersionId}
         AND coalesce(nullif(btrim(s.location_type), ''), '0') = '0')::int AS stops,
      (SELECT count(*) FROM transit_staging.stops s, transit.cities c
        WHERE s.feed_version_id = ${feedVersionId} AND c.city_id = ${cityId}
          AND coalesce(nullif(btrim(s.location_type), ''), '0') = '0'
          AND NOT ST_DWithin(c.bounds::geography,
                             ST_SetSRID(ST_MakePoint(s.stop_lon::float8, s.stop_lat::float8), 4326)::geography, 1500))::int AS outside,
      (SELECT count(*) FROM (SELECT trip_id FROM transit_staging.stop_times WHERE feed_version_id = ${feedVersionId}
                             GROUP BY trip_id HAVING count(*) < 2) t)::int AS short_trips`);
  const row = result.rows[0];
  return { stops: row?.stops ?? 0, outside: row?.outside ?? 0, shortTrips: row?.short_trips ?? 0 };
}

/**
 * Typed core tables from staging (promote_feed with its quality gates), walking transfers and
 * access stops of the grid; returns the rows of each core table. Run in one transaction.
 */
export async function promoteFeed(db: Database, feedVersionId: number): Promise<Record<string, number>> {
  await db.execute(sql`CALL transit.promote_feed(${feedVersionId})`);
  // Statistics for the rows just added (visible to ANALYZE in this transaction), so the next
  // steps and the first timetable export get sensible plans.
  await db.execute(sql`SELECT transit.analyze_feed_tables()`);
  await db.execute(sql`CALL transit.rebuild_transfers(${feedVersionId})`);
  await db.execute(sql`CALL transit.rebuild_hex_stop_access(${feedVersionId})`);
  await db.execute(sql`SELECT transit.analyze_feed_tables()`);
  const id = feedVersionId;
  const result = await db.execute<Record<string, number>>(sql`
    SELECT (SELECT count(*) FROM transit.agencies WHERE feed_version_id = ${id})::int AS agencies,
           (SELECT count(*) FROM transit.routes WHERE feed_version_id = ${id})::int AS routes,
           (SELECT count(*) FROM transit.stops WHERE feed_version_id = ${id})::int AS stops,
           (SELECT count(*) FROM transit.trips WHERE feed_version_id = ${id})::int AS trips,
           (SELECT count(*) FROM transit.stop_times WHERE feed_version_id = ${id})::int AS stop_times,
           (SELECT count(*) FROM transit.service_dates WHERE feed_version_id = ${id})::int AS service_dates,
           (SELECT count(*) FROM transit.transfers WHERE feed_version_id = ${id})::int AS transfers,
           (SELECT count(*) FROM transit.hex_stop_access WHERE feed_version_id = ${id})::int AS hex_stop_access`);
  return result.rows[0] ?? {};
}
