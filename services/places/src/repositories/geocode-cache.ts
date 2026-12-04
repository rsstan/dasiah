// Geocoder answers kept per city and normalised query (places.geocode_cache).
import type { Database, LatLonPoint } from '@heatmap/common';
import { and, eq, gt, sql } from 'drizzle-orm';
import { geocodeCache, latOf, lonOf } from './schema.ts';

export interface CachedAnswer {
  displayName: string;
  lat: number;
  lon: number;
  /** false when the entry has expired (still usable when the geocoder is down). */
  fresh: boolean;
}

export async function findCachedAnswer(
  db: Database,
  cityCode: string,
  queryNorm: string,
): Promise<CachedAnswer | undefined> {
  const [row] = await db
    .select({
      displayName: geocodeCache.displayName,
      lat: latOf(geocodeCache.geom),
      lon: lonOf(geocodeCache.geom),
      fresh: sql<boolean>`${gt(geocodeCache.expiresAt, sql`now()`)}`,
    })
    .from(geocodeCache)
    .where(and(eq(geocodeCache.cityCode, cityCode), eq(geocodeCache.queryNorm, queryNorm)));
  return row;
}

export async function storeAnswer(
  db: Database,
  entry: {
    cityCode: string;
    queryNorm: string;
    displayName: string;
    location: LatLonPoint;
    provider: string;
    ttlS: number;
  },
): Promise<void> {
  const expiresAt = sql`now() + make_interval(secs => ${entry.ttlS})`;
  await db
    .insert(geocodeCache)
    .values({
      cityCode: entry.cityCode,
      queryNorm: entry.queryNorm,
      displayName: entry.displayName,
      geom: entry.location,
      provider: entry.provider,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [geocodeCache.cityCode, geocodeCache.queryNorm],
      set: {
        displayName: entry.displayName,
        geom: entry.location,
        provider: entry.provider,
        fetchedAt: sql`now()`,
        expiresAt,
      },
    });
}
