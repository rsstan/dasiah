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
  readonly isEnabled: boolean;
  /** Cells of the grid. */
  readonly cellCount: number;
}

export interface NewCity {
  readonly code: string;
  readonly name: string;
  readonly countryCode: string;
  readonly timezone: string;
  readonly h3Resolution: number;
  /** GeoJSON Polygon or MultiPolygon. */
  readonly boundaryGeoJson: string;
}

export interface FeedSourceRecord {
  readonly cityId: number;
  readonly code: string;
  readonly name: string;
  readonly url: string;
  readonly license: string;
}

/**
 * A GeoJSON boundary as the stored MultiPolygon: made valid (a simplified OSM polygon may
 * touch itself) and reduced to its polygon parts.
 */
const boundaryOf = (geoJson: string) =>
  sql`ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}), 4326)), 3))`;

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
      isEnabled: cities.isEnabled,
      cellCount: sql<number>`(SELECT count(*)::int FROM ${hexCells} WHERE ${hexCells.cityId} = ${cities.cityId})`,
    })
    .from(cities)
    .leftJoinLateral(active, sql`true`)
    .$dynamic();
}

export async function listEnabledCities(db: Database): Promise<CityRow[]> {
  return selectCities(db).where(eq(cities.isEnabled, true)).orderBy(asc(cities.name));
}

/** Every city, disabled ones included (admin). */
export async function listAllCities(db: Database): Promise<CityRow[]> {
  return selectCities(db).orderBy(asc(cities.name));
}

/** Stores a city; a taken code fails with 23505 (unique violation). */
export async function insertCity(db: Database, city: NewCity): Promise<number> {
  const rows = await db
    .insert(cities)
    .values({
      code: city.code,
      name: city.name,
      countryCode: city.countryCode,
      timezone: city.timezone,
      h3Resolution: city.h3Resolution,
      bounds: boundaryOf(city.boundaryGeoJson),
    })
    .returning({ cityId: cities.cityId });
  const row = rows[0];
  if (row === undefined) {
    throw new Error('the city was not inserted');
  }
  return row.cityId;
}

/** Name and visibility; returns false when there is no such city. */
export async function updateCity(
  db: Database,
  code: string,
  change: { readonly name?: string; readonly isEnabled?: boolean },
): Promise<boolean> {
  const rows = await db
    .update(cities)
    .set({
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.isEnabled === undefined ? {} : { isEnabled: change.isEnabled }),
    })
    .where(eq(cities.code, code))
    .returning({ cityId: cities.cityId });
  return rows.length > 0;
}

export async function listFeedSources(db: Database): Promise<FeedSourceRecord[]> {
  return db
    .select({
      cityId: feedSources.cityId,
      code: feedSources.code,
      name: feedSources.name,
      url: feedSources.url,
      license: feedSources.license,
    })
    .from(feedSources)
    .orderBy(asc(feedSources.code));
}

/** A taken source code fails with 23505. */
export async function insertFeedSource(db: Database, source: FeedSourceRecord): Promise<void> {
  await db.insert(feedSources).values(source);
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
    .set({ bounds: boundaryOf(boundaryGeoJson) })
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

/** The stored boundary of a city as GeoJSON (MultiPolygon), or undefined for an unknown city. */
export async function findBoundary(db: Database, code: string): Promise<string | undefined> {
  const rows = await db
    .select({ geoJson: sql<string>`ST_AsGeoJSON(${cities.bounds})` })
    .from(cities)
    .where(eq(cities.code, code))
    .limit(1);
  return rows[0]?.geoJson;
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
