// Drizzle description of schemas `transit` and `transit_staging`. The SQL migrations
// (services/transit-data/migrations) own the structure; this file mirrors the tables the service
// queries and is checked against the database by tests/cross-service/src/drizzle-schema.itest.ts.
// Heavy statements (GTFS promotion, artifacts) stay SQL in the repositories and in the database.
import { bytea, geographyPoint } from '@heatmap/common';
import {
  bigint,
  boolean,
  char,
  customType,
  date,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const transit = pgSchema('transit');

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A PostGIS area in EWKB hex; written and read with ST_* functions in SQL, never decoded here. */
const geometryArea = customType<{ data: string }>({ dataType: () => 'geometry(MultiPolygon, 4326)' });

export type FeedStatus = 'downloading' | 'downloaded' | 'staged' | 'validated' | 'active' | 'archived' | 'failed';

export const cities = transit.table('cities', {
  cityId: smallint('city_id').primaryKey().generatedByDefaultAsIdentity(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  countryCode: char('country_code', { length: 2 }).notNull(),
  timezone: text('timezone').notNull(),
  h3Resolution: smallint('h3_resolution').notNull().default(9),
  bounds: geometryArea('bounds').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
});

export const feedSources = transit.table('feed_sources', {
  feedSourceId: smallint('feed_source_id').primaryKey().generatedByDefaultAsIdentity(),
  cityId: smallint('city_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  license: text('license').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
});

export const feedVersions = transit.table('feed_versions', {
  feedVersionId: integer('feed_version_id').primaryKey().generatedAlwaysAsIdentity(),
  feedSourceId: smallint('feed_source_id').notNull(),
  sha256: bytea('sha256'),
  storageKey: text('storage_key'),
  fetchedAt: at('fetched_at').notNull().defaultNow(),
  validFrom: date('valid_from', { mode: 'string' }),
  validTo: date('valid_to', { mode: 'string' }),
  status: text('status').$type<FeedStatus>().notNull().default('downloaded'),
  activatedAt: at('activated_at'),
  archivedAt: at('archived_at'),
  errorMessage: text('error_message'),
});

export const stops = transit.table('stops', {
  feedVersionId: integer('feed_version_id').notNull(),
  stopId: integer('stop_id').notNull(),
  gtfsId: text('gtfs_id').notNull(),
  name: text('name').notNull(),
  geom: geographyPoint('geom').notNull(),
});

export const transfers = transit.table('transfers', {
  feedVersionId: integer('feed_version_id').notNull(),
  fromStopId: integer('from_stop_id').notNull(),
  toStopId: integer('to_stop_id').notNull(),
  walkS: smallint('walk_s').notNull(),
});

export const hexCells = transit.table('hex_cells', {
  h3Index: text('h3_index').primaryKey(),
  cityId: smallint('city_id').notNull(),
  centroid: geographyPoint('centroid').notNull(),
});

export const hexStopAccess = transit.table('hex_stop_access', {
  feedVersionId: integer('feed_version_id').notNull(),
  h3Index: text('h3_index').notNull(),
  stopId: integer('stop_id').notNull(),
  walkS: smallint('walk_s').notNull(),
});

export const outbox = transit.table('outbox', {
  eventId: uuid('event_id').primaryKey().defaultRandom(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  occurredAt: at('occurred_at').notNull().defaultNow(),
  publishedAt: at('published_at'),
  correlationId: text('correlation_id'),
  traceparent: text('traceparent'),
});

/** The active feed version of each city (view v_active_feeds). */
export const activeFeeds = transit
  .view('v_active_feeds', {
    cityCode: text('city_code').notNull(),
    sourceCode: text('source_code').notNull(),
    feedVersionId: integer('feed_version_id').notNull(),
    validFrom: date('valid_from', { mode: 'string' }),
    validTo: date('valid_to', { mode: 'string' }),
    activatedAt: at('activated_at'),
  })
  .existing();

/** Coverage of the active feed per city (materialized view, refreshed on activation). */
export const cityCoverage = transit
  .materializedView('mv_city_coverage', {
    cityCode: text('city_code').notNull(),
    feedVersionId: integer('feed_version_id').notNull(),
    hexTotal: bigint('hex_total', { mode: 'number' }).notNull(),
    hexWithStop: bigint('hex_with_stop', { mode: 'number' }).notNull(),
    stops: bigint('stops', { mode: 'number' }).notNull(),
    routes: bigint('routes', { mode: 'number' }).notNull(),
    trips: bigint('trips', { mode: 'number' }).notNull(),
  })
  .existing();

/** Every table described here, for the consistency test. */
export const TABLES = { cities, feedSources, feedVersions, stops, transfers, hexCells, hexStopAccess, outbox };

/** GTFS files staged by an import, with the staging table of each. */
export const STAGED_FILES = {
  'agency.txt': 'agency',
  'routes.txt': 'routes',
  'stops.txt': 'stops',
  'trips.txt': 'trips',
  'stop_times.txt': 'stop_times',
  'calendar.txt': 'calendar',
  'calendar_dates.txt': 'calendar_dates',
  'frequencies.txt': 'frequencies',
} as const;

export type StagingTable = (typeof STAGED_FILES)[keyof typeof STAGED_FILES];
