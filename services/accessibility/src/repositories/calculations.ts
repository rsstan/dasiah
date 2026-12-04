// Calculations, their results and the event that announces them (outbox).
import type { Database } from '@heatmap/common';
import { and, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { calculationResults, calculations, feedSnapshots, outbox } from './schema.ts';

export interface CalculationRecord {
  readonly calculationId: string;
  readonly status: 'running' | 'done' | 'failed';
  readonly cityCode: string;
  readonly originH3: string;
  readonly feedVersionId: number;
  readonly serviceDate: string;
  readonly departureS: number;
  readonly windowS: number;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
  readonly expiresAt: Date;
  readonly errorCode: string | null;
  /** Number of result cells; only for a finished calculation. */
  readonly cellCount: number | null;
}

/** What identifies a question: the same key gives the same map. */
export interface CalculationKey {
  readonly feedVersionId: number;
  readonly originH3: string;
  readonly serviceDate: string;
  readonly departureS: number;
  readonly windowS: number;
  readonly algoVersion: number;
}

export interface CellResults {
  readonly h3: readonly string[];
  readonly transitS: readonly (number | null)[];
  readonly carS: readonly (number | null)[];
  readonly hasStop: readonly boolean[];
}

async function findWhere(db: Database, where: SQL | undefined): Promise<CalculationRecord | undefined> {
  const rows = await db
    .select({
      calculationId: calculations.calculationId,
      status: calculations.status,
      cityCode: feedSnapshots.cityCode,
      originH3: calculations.originH3,
      feedVersionId: calculations.feedVersionId,
      serviceDate: calculations.serviceDate,
      departureS: calculations.departureS,
      windowS: calculations.windowS,
      createdAt: calculations.createdAt,
      completedAt: calculations.completedAt,
      expiresAt: calculations.expiresAt,
      errorCode: calculations.errorCode,
      cellCount: sql<number | null>`CASE WHEN ${calculations.status} = 'done' THEN (
        SELECT count(*)::int FROM ${calculationResults}
         WHERE ${calculationResults.calculationId} = ${calculations.calculationId}) END`,
    })
    .from(calculations)
    .innerJoin(feedSnapshots, eq(feedSnapshots.feedVersionId, calculations.feedVersionId))
    .where(where)
    .limit(1);
  return rows[0];
}

export function findCalculation(db: Database, calculationId: string): Promise<CalculationRecord | undefined> {
  return findWhere(db, eq(calculations.calculationId, calculationId));
}

/** A running or finished calculation of the same question (failed ones may be retried). */
export function findByKey(db: Database, key: CalculationKey): Promise<CalculationRecord | undefined> {
  return findWhere(
    db,
    and(
      eq(calculations.feedVersionId, key.feedVersionId),
      eq(calculations.originH3, key.originH3),
      eq(calculations.serviceDate, key.serviceDate),
      eq(calculations.departureS, key.departureS),
      eq(calculations.windowS, key.windowS),
      eq(calculations.algoVersion, key.algoVersion),
      inArray(calculations.status, ['running', 'done']),
    ),
  );
}

/** Takes the key (status `running`); a concurrent identical question fails with 23505. */
export async function insertCalculation(db: Database, id: string, key: CalculationKey, ttlS: number): Promise<void> {
  await db.insert(calculations).values({
    calculationId: id,
    ...key,
    expiresAt: sql`now() + make_interval(secs => ${ttlS})`,
  });
}

/** All cells in one statement (unnest of arrays): a map has thousands of them. */
export async function insertResults(db: Database, id: string, cells: CellResults): Promise<void> {
  await db.execute(sql`
    INSERT INTO ${calculationResults} (calculation_id, h3_index, transit_s, car_s, has_stop)
    SELECT ${id}, h, t, c, s
      FROM unnest(${sql.param(cells.h3)}::text[], ${sql.param(cells.transitS)}::int[],
                  ${sql.param(cells.carS)}::int[], ${sql.param(cells.hasStop)}::bool[]) AS u(h, t, c, s)`);
}

export async function markDone(db: Database, id: string): Promise<void> {
  await db.update(calculations).set({ status: 'done' }).where(eq(calculations.calculationId, id));
}

export async function markFailed(db: Database, id: string, errorCode: string): Promise<void> {
  await db.update(calculations).set({ status: 'failed', errorCode }).where(eq(calculations.calculationId, id));
}

/** Calculations still `running` that started more than `olderThanS` ago become `interrupted`. */
export async function failRunning(db: Database, olderThanS: number): Promise<number> {
  const rows = await db
    .update(calculations)
    .set({ status: 'failed', errorCode: 'interrupted' })
    .where(
      and(
        eq(calculations.status, 'running'),
        lt(calculations.createdAt, sql`now() - make_interval(secs => ${olderThanS})`),
      ),
    )
    .returning({ id: calculations.calculationId });
  return rows.length;
}

/** One batch of expired calculations removed (cascade to results); returns how many. */
export async function purgeExpiredBatch(db: Database): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`SELECT accessibility.purge_expired() AS n`);
  return Number(result.rows[0]?.n ?? 0);
}

export interface CalculationCompleted {
  readonly calculationId: string;
  readonly cityCode: string;
  readonly originH3: string;
  readonly userId: string | null;
  readonly cacheHit: boolean;
}

/** accessibility.calculation.completed.v1 in the outbox, in the caller's transaction. */
export async function writeCompleted(db: Database, payload: CalculationCompleted): Promise<void> {
  await db.insert(outbox).values({ eventType: 'accessibility.calculation.completed.v1', payload });
}
