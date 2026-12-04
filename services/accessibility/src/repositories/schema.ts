// Drizzle description of schema `accessibility`. The SQL migrations (services/accessibility/migrations)
// own the structure; this file mirrors it for typed queries and is checked against the database by
// tests/cross-service/src/drizzle-schema.itest.ts.
import {
  boolean,
  char,
  date,
  integer,
  jsonb,
  numeric,
  pgSchema,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const accessibility = pgSchema('accessibility');

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const ratioClasses = accessibility.table('ratio_classes', {
  classId: smallint('class_id').primaryKey(),
  code: text('code').notNull(),
  label: text('label').notNull(),
  minRatio: numeric('min_ratio', { precision: 5, scale: 2 }),
  maxRatio: numeric('max_ratio', { precision: 5, scale: 2 }),
  color: char('color', { length: 7 }).notNull(),
  sortOrder: smallint('sort_order').notNull(),
});

export const feedSnapshots = accessibility.table('feed_snapshots', {
  feedVersionId: integer('feed_version_id').primaryKey(),
  cityCode: text('city_code').notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }).notNull(),
  loadedAt: at('loaded_at').notNull().defaultNow(),
  isCurrent: boolean('is_current').notNull().default(false),
});

export const calculations = accessibility.table('calculations', {
  calculationId: uuid('calculation_id').primaryKey().defaultRandom(),
  feedVersionId: integer('feed_version_id').notNull(),
  originH3: text('origin_h3').notNull(),
  serviceDate: date('service_date', { mode: 'string' }).notNull(),
  departureS: integer('departure_s').notNull(),
  windowS: smallint('window_s').notNull().default(0),
  algoVersion: smallint('algo_version').notNull(),
  status: text('status').$type<'running' | 'done' | 'failed'>().notNull().default('running'),
  createdAt: at('created_at').notNull().defaultNow(),
  completedAt: at('completed_at'),
  expiresAt: at('expires_at').notNull(),
  errorCode: text('error_code'),
});

export const calculationResults = accessibility.table('calculation_results', {
  calculationId: uuid('calculation_id').notNull(),
  h3Index: text('h3_index').notNull(),
  transitS: integer('transit_s'),
  carS: integer('car_s'),
  hasStop: boolean('has_stop').notNull(),
});

export const outbox = accessibility.table('outbox', {
  eventId: uuid('event_id').primaryKey().defaultRandom(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  occurredAt: at('occurred_at').notNull().defaultNow(),
  publishedAt: at('published_at'),
  correlationId: text('correlation_id'),
  traceparent: text('traceparent'),
});

export const processedMessages = accessibility.table('processed_messages', {
  messageId: uuid('message_id').primaryKey(),
  eventType: text('event_type').notNull(),
  processedAt: at('processed_at').notNull().defaultNow(),
});

export const carRouting = accessibility.table('car_routing', {
  cityCode: text('city_code').primaryKey(),
  osrmUrl: text('osrm_url').notNull(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/** Results with the derived ratio and class (view v_calculation_results). */
export const calculationResultsView = accessibility
  .view('v_calculation_results', {
    calculationId: uuid('calculation_id').notNull(),
    h3Index: text('h3_index').notNull(),
    transitS: integer('transit_s'),
    carS: integer('car_s'),
    ratio: numeric('ratio'),
    classCode: text('class_code').notNull(),
    color: char('color', { length: 7 }).notNull(),
  })
  .existing();

/** Every table of the schema, for the consistency test. */
export const TABLES = {
  ratioClasses,
  feedSnapshots,
  calculations,
  calculationResults,
  outbox,
  processedMessages,
  carRouting,
};
