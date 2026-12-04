// Drizzle description of schema `places`. The SQL migrations (services/places/migrations) own the
// structure; this file mirrors it for typed queries and is checked against the database by
// tests/cross-service/src/drizzle-schema.itest.ts.
import { geographyPoint } from '@heatmap/common';
import { sql } from 'drizzle-orm';
import { bigint, pgSchema, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const places = pgSchema('places');

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const placeKinds = places.table('place_kinds', {
  kindId: smallint('kind_id').primaryKey(),
  code: text('code').notNull(),
  label: text('label').notNull(),
});

export const geocodeCache = places.table('geocode_cache', {
  geocodeId: bigint('geocode_id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  cityCode: text('city_code').notNull(),
  queryNorm: text('query_norm').notNull(),
  displayName: text('display_name').notNull(),
  geom: geographyPoint('geom').notNull(),
  provider: text('provider').notNull(),
  fetchedAt: at('fetched_at').notNull().defaultNow(),
  expiresAt: at('expires_at').notNull(),
});

export const savedPlaces = places.table('saved_places', {
  placeId: uuid('place_id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull(),
  kindId: smallint('kind_id').notNull(),
  label: text('label').notNull(),
  addressText: text('address_text').notNull(),
  cityCode: text('city_code').notNull(),
  geom: geographyPoint('geom').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

export const searchHistory = places.table('search_history', {
  historyId: bigint('history_id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').notNull(),
  calculationId: uuid('calculation_id').notNull(),
  cityCode: text('city_code').notNull(),
  originH3: text('origin_h3').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const processedMessages = places.table('processed_messages', {
  messageId: uuid('message_id').primaryKey(),
  eventType: text('event_type').notNull(),
  processedAt: at('processed_at').notNull().defaultNow(),
});

/** Every table of the schema, for the consistency test. */
export const TABLES = { placeKinds, geocodeCache, savedPlaces, searchHistory, processedMessages };

/** Latitude and longitude of a geography point column, for selects. */
export const latOf = (column: typeof savedPlaces.geom | typeof geocodeCache.geom) =>
  sql<number>`ST_Y(${column}::geometry)`;
export const lonOf = (column: typeof savedPlaces.geom | typeof geocodeCache.geom) =>
  sql<number>`ST_X(${column}::geometry)`;
