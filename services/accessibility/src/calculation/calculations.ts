// POST /calculations and friends (docs/05-algorithms.md#9):
//   cache hit (done)        -> 200
//   same question running   -> 202 (single flight: unique partial index calculations_cache_uq)
//   otherwise               -> compute now under the bulkhead -> 201
// The results, the status `done` and accessibility.calculation.completed.v1 are written in one
// transaction. A failed computation is recorded as `failed` with an error code.
import { randomUUID } from 'node:crypto';
import { databaseError, NotFoundError, ServiceUnavailableError, transaction, withSpan } from '@heatmap/common';
import { bulkhead, BulkheadRejectedError, type BulkheadPolicy } from 'cockatiel';
import type { AppContext } from '../context.ts';
import {
  failRunning,
  findByKey,
  findCalculation,
  insertCalculation,
  insertResults,
  markDone,
  markFailed,
  purgeExpiredBatch,
  writeCompleted,
  type CalculationKey,
  type CalculationRecord,
} from '../repositories/calculations.ts';
import { trafficFactor } from '../car/traffic.ts';
import { raptor } from '../raptor/raptor.ts';
import { cellTimes, medianTimes } from './cells.ts';
import { departures, normalise, type CalculationInput, type NormalisedRequest } from './request.ts';
import { PROBLEM } from '../problems.ts';
import { calculationDuration, calculationsTotal } from './metrics.ts';

export interface CalculationView {
  calculationId: string;
  status: 'running' | 'done' | 'failed';
  cityCode: string;
  originH3: string;
  feedVersionId: number;
  date: string;
  time: string;
  windowMinutes: number;
  cellCount: number | null;
  durationMs: number | null;
  createdAt: string;
  expiresAt: string;
  errorCode: string | null;
}

export type CalculationOutcome =
  | { readonly kind: 'cached'; readonly calculation: CalculationView }
  | { readonly kind: 'computed'; readonly calculation: CalculationView }
  | { readonly kind: 'running'; readonly calculation: CalculationView };

const pad = (n: number): string => String(n).padStart(2, '0');

function toView(row: CalculationRecord): CalculationView {
  return {
    calculationId: row.calculationId,
    status: row.status,
    cityCode: row.cityCode,
    originH3: row.originH3,
    feedVersionId: row.feedVersionId,
    date: row.serviceDate,
    time: `${pad(Math.floor(row.departureS / 3600))}:${pad(Math.floor((row.departureS % 3600) / 60))}`,
    windowMinutes: row.windowS / 60,
    cellCount: row.cellCount,
    durationMs:
      row.completedAt === null || row.status !== 'done' ? null : row.completedAt.getTime() - row.createdAt.getTime(),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    errorCode: row.errorCode,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CalculationService {
  private readonly ctx: AppContext;
  private readonly limiter: BulkheadPolicy;
  /** Results stay this long; the purge timer removes them afterwards. */
  private readonly ttlS = 86_400;

  constructor(ctx: AppContext) {
    this.ctx = ctx;
    this.limiter = bulkhead(ctx.config.MAX_PARALLEL_CALCS, ctx.config.MAX_QUEUED_CALCS);
  }

  async get(id: string): Promise<CalculationView> {
    if (!UUID.test(id)) {
      throw new NotFoundError('No such calculation.');
    }
    const row = await findCalculation(this.ctx.db, id);
    if (row === undefined) {
      throw new NotFoundError('No such calculation (it may have expired).');
    }
    return toView(row);
  }

  /** A map for the question: from the cache, being computed by another request, or computed now. */
  async request(input: CalculationInput, userId: string | undefined, now = new Date()): Promise<CalculationOutcome> {
    const outcome = await this.answer(input, userId, now);
    calculationsTotal.inc({ city: input.cityCode, outcome: outcome.kind });
    return outcome;
  }

  private async answer(input: CalculationInput, userId: string | undefined, now: Date): Promise<CalculationOutcome> {
    const snapshot = this.ctx.timetables.current(input.cityCode);
    // Unknown: not served here, or not in transit-data's list (once that list is known).
    if (
      !this.ctx.cities.accepts(input.cityCode) ||
      (snapshot === undefined && this.ctx.cities.isListed(input.cityCode) === false)
    ) {
      throw new NotFoundError(`Unknown city ${input.cityCode}.`, { type: PROBLEM.unknownCity });
    }
    if (snapshot === undefined) {
      throw new ServiceUnavailableError(`No timetable of ${input.cityCode} is loaded yet.`, 30, {
        type: PROBLEM.noTimetable,
      });
    }
    const req = normalise(input, snapshot, now);
    const key: CalculationKey = {
      feedVersionId: snapshot.feedVersionId,
      originH3: req.originH3,
      serviceDate: req.date,
      departureS: req.departureS,
      windowS: req.windowS,
      algoVersion: this.ctx.config.ALGO_VERSION,
    };

    const cached = await this.findByKey(key);
    if (cached !== undefined) {
      if (userId !== undefined) {
        await this.publish(cached, userId, true);
      }
      return cached.status === 'done'
        ? { kind: 'cached', calculation: cached }
        : { kind: 'running', calculation: cached };
    }

    return this.compute(req, key, userId);
  }

  private async findByKey(key: CalculationKey): Promise<CalculationView | undefined> {
    const row = await findByKey(this.ctx.db, key);
    return row === undefined ? undefined : toView(row);
  }

  private async compute(
    req: NormalisedRequest,
    key: CalculationKey,
    userId: string | undefined,
  ): Promise<CalculationOutcome> {
    const id = randomUUID();
    try {
      await insertCalculation(this.ctx.db, id, key, this.ttlS);
    } catch (error) {
      if (databaseError(error)?.code === '23505') {
        // Someone else started the same question a moment ago.
        const other = await this.findByKey(key);
        if (other !== undefined) {
          return other.status === 'done'
            ? { kind: 'cached', calculation: other }
            : { kind: 'running', calculation: other };
        }
      }
      throw error;
    }

    try {
      // The key is taken (row `running`) before waiting for a slot, so identical requests get 202.
      const { transitS, carS, hasStop, h3 } = await this.limiter
        .execute(() =>
          withSpan('calculation.compute', () => this.run(req), {
            'calculation.id': id,
            'calculation.city': req.cityCode,
          }),
        )
        .catch((error: unknown) => {
          if (error instanceof BulkheadRejectedError) {
            throw new ServiceUnavailableError('Too many maps are being computed right now.', 5, {
              type: PROBLEM.calculationsBusy,
            });
          }
          throw error;
        });
      await transaction(this.ctx.db, async (tx) => {
        await insertResults(tx, id, { h3, transitS, carS, hasStop });
        await markDone(tx, id);
        await writeCompleted(tx, {
          calculationId: id,
          cityCode: req.cityCode,
          originH3: req.originH3,
          userId: userId ?? null,
          cacheHit: false,
        });
      });
      this.ctx.outbox.wake();
    } catch (error) {
      const code = error instanceof ServiceUnavailableError ? errorCodeOf(error) : 'internal_error';
      await markFailed(this.ctx.db, id, code).catch((e: unknown) =>
        this.ctx.logger.error({ err: e }, 'could not mark the calculation failed'),
      );
      this.ctx.logger.warn({ calculation_id: id, error_code: code, err: error }, 'calculation failed');
      calculationsTotal.inc({ city: req.cityCode, outcome: 'failed' });
      throw error;
    }
    const view = await this.get(id);
    if (view.durationMs !== null) {
      calculationDuration.observe({ city: req.cityCode }, view.durationMs / 1000);
    }
    this.ctx.logger.info(
      { calculation_id: id, city: req.cityCode, cells: view.cellCount, duration_ms: view.durationMs },
      'calculation done',
    );
    return { kind: 'computed', calculation: view };
  }

  /** RAPTOR (per departure of the window) and OSRM in parallel; per-cell results. */
  private async run(req: NormalisedRequest) {
    const snapshot = this.ctx.timetables.current(req.cityCode);
    if (snapshot === undefined) {
      throw new ServiceUnavailableError('The timetable was unloaded.', 30, { type: PROBLEM.noTimetable });
    }
    const osrm = await this.ctx.carRouting.clientFor(req.cityCode);
    if (osrm === undefined) {
      throw new ServiceUnavailableError(`Car routing for ${req.cityCode} is not configured.`, 60, {
        type: PROBLEM.carRoutingUnavailable,
      });
    }
    const cells = snapshot.cells;
    // Traffic of the middle of the departure window (the car departs once).
    const traffic = trafficFactor(this.ctx.config.CAR_TRAFFIC, req.departureS + req.windowS / 2);
    const carPromise = osrm.carTimes(req.origin, cells.lat, cells.lon, traffic).catch((error: unknown) => {
      // A map with wrong car times would mislead: the calculation fails instead (cached maps keep working).
      const retry = error instanceof ServiceUnavailableError ? error.retryAfterS : undefined;
      throw new ServiceUnavailableError(
        `Car routing for ${req.cityCode} is unavailable.`,
        retry ?? 15,
        {
          type: PROBLEM.carRoutingUnavailable,
        },
        { cause: error },
      );
    });
    carPromise.catch(() => undefined); // awaited below; avoid an unhandled rejection meanwhile
    const timetable = await this.ctx.timetables.timetable(snapshot, req.date).catch((error: unknown) => {
      throw new ServiceUnavailableError(
        'The timetable of this date cannot be loaded.',
        30,
        { type: PROBLEM.noTimetable },
        { cause: error },
      );
    });
    const runs = await withSpan('raptor.query', async () =>
      departures(req).map((departure) => {
        const { arrival } = raptor(timetable, req.origin, departure);
        return cellTimes(cells, timetable, arrival, req.origin, departure);
      }),
    );
    const transitS = runs.length === 1 ? (runs[0]?.transitS ?? []) : medianTimes(runs.map((r) => r.transitS));
    const hasStop = runs[0]?.hasStop ?? [];
    const carS = await carPromise;
    return { transitS, carS, hasStop, h3: cells.h3 };
  }

  /** A signed-in user asked a question that was already answered: history still records it. */
  private async publish(calculation: CalculationView, userId: string, cacheHit: boolean): Promise<void> {
    await transaction(this.ctx.db, (tx) =>
      writeCompleted(tx, {
        calculationId: calculation.calculationId,
        cityCode: calculation.cityCode,
        originH3: calculation.originH3,
        userId,
        cacheHit,
      }),
    );
    this.ctx.outbox.wake();
  }

  /** Removes expired calculations (cascade to results); returns how many. */
  async purgeExpired(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await purgeExpiredBatch(this.ctx.db);
      total += n;
      if (n < 500) {
        return total;
      }
    }
  }

  /** Calculations left `running` by a crash or restart can never finish. */
  async failInterrupted(olderThanS: number): Promise<number> {
    return failRunning(this.ctx.db, olderThanS);
  }
}

function errorCodeOf(error: ServiceUnavailableError): string {
  switch (error.type) {
    case PROBLEM.carRoutingUnavailable:
      return 'osrm_unavailable';
    case PROBLEM.noTimetable:
      return 'timetable_unavailable';
    case PROBLEM.calculationsBusy:
      return 'busy';
    default:
      return 'upstream_unavailable';
  }
}
