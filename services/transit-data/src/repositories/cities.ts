// Cities, their grid and coverage (schema transit only).
import { databaseError, type Database } from '@heatmap/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { GridCell } from '../domain/grid.ts';
import { activeFeeds, cities, cityCoverage, feedSources, feedVersions, hexCells } from './schema.ts';

export interface CityRow {
  readonly cityId: number;
  readonly code: string;
  readonly name: string;
  readonly countryCode: string;
  readonly timezone: string;
  readonly h3Resolution: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly feedVersionId: number | null;
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

function selectCities(db: Database) {
  const active = db
    .select({
      feedVersionId: activeFeeds.feedVersionId,
      validFrom: activeFeeds.validFrom,
      validTo: activeFeeds.validTo,
    })
    .from(activeFeeds)
    .where(eq(activeFeeds.cityCode, cities.code))
    .orderBy(desc(activeFeeds.activatedAt))
    .limit(1)
    .as('af');
  return db
    .select({
      cityId: cities.cityId,
      code: cities.code,
      name: cities.name,
      countryCode: cities.countryCode,
      timezone: cities.timezone,
      h3Resolution: cities.h3Resolution,
      west: sql<number>`ST_XMin(${cities.bounds})`,
      south: sql<number>`ST_YMin(${cities.bounds})`,
      east: sql<number>`ST_XMax(${cities.bounds})`,
      north: sql<number>`ST_YMax(${cities.bounds})`,
      feedVersionId: active.feedVersionId,
      validFrom: active.validFrom,
      validTo: active.validTo,
    })
    .from(cities)
    .leftJoinLateral(active, sql`true`)
    .$dynamic();
}

export async function listEnabledCities(db: Database): Promise<CityRow[]> {
  return selectCities(db).where(eq(cities.isEnabled, true)).orderBy(asc(cities.name));
}

export async function findCity(db: Database, code: string): Promise<CityRow | undefined> {
  const rows = await selectCities(db).where(eq(cities.code, code)).limit(1);
  return rows[0];
}

/** undefined while no feed has been activated (the view is created WITH NO DATA). */
export async function findCoverage(db: Database, code: string) {
  try {
    const rows = await db
      .select()
      .from(cityCoverage)
      .where(eq(cityCoverage.cityCode, code))
      .orderBy(desc(cityCoverage.feedVersionId))
      .limit(1);
    return rows[0];
  } catch (error) {
    if (databaseError(error)?.code === '55000') {
      return undefined; // materialized view has not been populated yet
    }
    throw error;
  }
}

/**
 * Replaces the boundary and the grid of a city: cells that are no longer inside are removed
 * (with their access stops), new cells are added. Returns the counts.
 */
export async function replaceGrid(
  db: Database,
  cityId: number,
  boundaryGeoJson: string,
  cells: readonly GridCell[],
): Promise<{ removed: number; added: number; total: number }> {
  await db
    .update(cities)
    .set({ bounds: sql`ST_SetSRID(ST_GeomFromGeoJSON(${boundaryGeoJson}), 4326)` })
    .where(eq(cities.cityId, cityId));
  const ids = cells.map((c) => c.h3);
  const removed = await db
    .delete(hexCells)
    .where(and(eq(hexCells.cityId, cityId), sql`NOT (${hexCells.h3Index} = ANY (${sql.param(ids)}::text[]))`))
    .returning({ h3Index: hexCells.h3Index });
  let added = 0;
  const chunk = 2_000;
  for (let i = 0; i < cells.length; i += chunk) {
    const part = cells.slice(i, i + chunk);
    const result = await db.execute(sql`
      INSERT INTO ${hexCells} (h3_index, city_id, centroid)
      SELECT h, ${cityId}, ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography
      FROM unnest(${sql.param(part.map((c) => c.h3))}::text[], ${sql.param(part.map((c) => c.lon))}::float8[],
                  ${sql.param(part.map((c) => c.lat))}::float8[]) AS t(h, lon, lat)
      ON CONFLICT (h3_index) DO NOTHING`);
    added += result.rowCount ?? 0;
  }
  return { removed: removed.length, added, total: cells.length };
}

/** Feed versions of a city whose access stops depend on the grid. */
export async function loadedFeedVersions(db: Database, cityId: number): Promise<number[]> {
  const rows = await db
    .select({ feedVersionId: feedVersions.feedVersionId })
    .from(feedVersions)
    .innerJoin(feedSources, eq(feedSources.feedSourceId, feedVersions.feedSourceId))
    .where(and(eq(feedSources.cityId, cityId), inArray(feedVersions.status, ['validated', 'active'])));
  return rows.map((r) => r.feedVersionId);
}

export async function rebuildHexStopAccess(db: Database, feedVersionId: number): Promise<void> {
  await db.execute(sql`CALL transit.rebuild_hex_stop_access(${feedVersionId})`);
}
