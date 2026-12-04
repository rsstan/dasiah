// The Drizzle tables of every service (repositories/schema.ts) against the database built by the
// SQL migrations, which own the schema (docs/02-architecture.md#decisions, D2): every table and
// view described in TypeScript exists with exactly these columns, of the same type and
// nullability. A migration that is not mirrored in schema.ts, or the other way round, fails here.
import * as accessibility from '@heatmap/accessibility/src/repositories/schema.ts';
import * as identity from '@heatmap/identity/src/repositories/schema.ts';
import * as places from '@heatmap/places/src/repositories/schema.ts';
import * as transit from '@heatmap/transit-data/src/repositories/schema.ts';
import { startDatabase, type TestDatabase } from '@heatmap/testing';
import { isView, type Column } from 'drizzle-orm';
import {
  getMaterializedViewConfig,
  getTableConfig,
  getViewConfig,
  isPgMaterializedView,
  isPgView,
  PgTable,
  type PgMaterializedView,
  type PgView,
} from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let db: TestDatabase;

beforeAll(async () => {
  db = await startDatabase({ services: ['identity', 'transit-data', 'accessibility', 'places'] });
}, 300_000);

afterAll(async () => {
  await db?.stop();
});

interface ColumnShape {
  readonly type: string;
  readonly notNull?: boolean;
}

/** One spelling for a type: no spaces or schema prefix, `char` as PostgreSQL names it. */
function normalise(type: string): string {
  return type
    .replace(/\s+/g, '')
    .replace(/^[a-z_]+\./, '')
    .replace(/^char\(/, 'character(')
    .toLowerCase();
}

/** Columns of a relation as the database has them; a domain counts as its base type. */
async function columnsInDatabase(schema: string, name: string): Promise<Record<string, ColumnShape>> {
  const { rows } = await db.admin.query<{ name: string; type: string; not_null: boolean }>(
    `SELECT a.attname AS name,
            format_type(CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE a.atttypid END,
                        CASE WHEN t.typtype = 'd' THEN t.typtypmod ELSE a.atttypmod END) AS type,
            a.attnotnull AS not_null
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_type t ON t.oid = a.atttypid
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped`,
    [schema, name],
  );
  return Object.fromEntries(rows.map((r) => [r.name, { type: normalise(r.type), notNull: r.not_null }]));
}

function shapes(columns: readonly Column[], withNullability: boolean): Record<string, ColumnShape> {
  return Object.fromEntries(
    columns.map((c) => [
      c.name,
      withNullability ? { type: normalise(c.getSQLType()), notNull: c.notNull } : { type: normalise(c.getSQLType()) },
    ]),
  );
}

type Relation = PgTable | PgView | PgMaterializedView;

function describeRelation(relation: Relation): { schema: string; name: string; columns: Column[]; isTable: boolean } {
  if (isPgView(relation)) {
    const config = getViewConfig(relation);
    return {
      schema: config.schema ?? 'public',
      name: config.name,
      columns: Object.values(config.selectedFields) as Column[],
      isTable: false,
    };
  }
  if (isPgMaterializedView(relation)) {
    const config = getMaterializedViewConfig(relation);
    return {
      schema: config.schema ?? 'public',
      name: config.name,
      columns: Object.values(config.selectedFields) as Column[],
      isTable: false,
    };
  }
  const config = getTableConfig(relation);
  return { schema: config.schema ?? 'public', name: config.name, columns: config.columns, isTable: true };
}

/** Tables and views a schema module exports. */
function relationsOf(module: Record<string, unknown>): Relation[] {
  return Object.values(module).filter((value): value is Relation => value instanceof PgTable || isView(value));
}

const SERVICES = { identity, places, accessibility, 'transit-data': transit } as const;

describe.each(Object.entries(SERVICES))('Drizzle schema of %s', (_service, module) => {
  const relations = relationsOf(module);

  it('describes at least every table listed in TABLES', () => {
    expect(relations.length).toBeGreaterThanOrEqual(Object.keys(module.TABLES).length);
  });

  it.each(relations.map((r) => [describeRelation(r).name, r] as const))(
    '%s matches the database',
    async (_name, relation) => {
      const { schema, name, columns, isTable } = describeRelation(relation);
      const actual = await columnsInDatabase(schema, name);
      expect(Object.keys(actual).length, `${schema}.${name} does not exist`).toBeGreaterThan(0);
      if (isTable) {
        expect(shapes(columns, true)).toEqual(actual);
      } else {
        // A view's columns are never NOT NULL in the catalogue; and a view may have columns the
        // service does not read.
        const wanted = shapes(columns, false);
        const present = Object.fromEntries(
          Object.keys(wanted).map((column) => [
            column,
            actual[column] === undefined ? undefined : { type: actual[column].type },
          ]),
        );
        expect(wanted).toEqual(present);
      }
    },
  );
});
