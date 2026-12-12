// HTTP routes of accessibility; schemas come from contracts/openapi/accessibility.yaml.
import { gzipSync } from 'node:zlib';
import { ConflictError, currentContext, ForbiddenError, routeSchema, type FastifyInstance } from '@heatmap/common';
import { isAdmin, openApiDocuments } from '@heatmap/contracts';
import type { CalculationService } from '../calculation/calculations.ts';
import type { CalculationInput } from '../calculation/request.ts';
import type { AppContext } from '../context.ts';
import { findLegend, findResults } from '../repositories/results.ts';
import { PROBLEM } from '../problems.ts';

const contract = (method: string, path: string) => routeSchema(openApiDocuments.accessibility, method, path);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin routes are guarded by the gateway too; this check keeps a direct call from working. */
function requireAdmin(): void {
  if (!isAdmin(currentContext()?.userRole)) {
    throw new ForbiddenError('Administrators only.', { type: '/problems/admin-only' });
  }
}

/** Legend classes are reference data: they change only with a migration or the reference seed. */
export const LEGEND_CACHE = { name: 'legend', ttlS: 3_600 } as const;
/** The cells of a finished map (about 5 000; the heaviest read of the service). */
export const RESULTS_CACHE = { name: 'results', ttlS: 86_400 } as const;
/**
 * Part of the cache keys of the legend and of results: they carry the classes derived from the
 * thresholds (db/seed/reference/accessibility.sql), which must not outlive a change of them.
 * Bump it with the thresholds.
 */
export const LEGEND_VERSION = 'v2';

const toNumber = (v: string | null): number | null => (v === null ? null : Number(v));

export async function registerRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  calculations: CalculationService,
): Promise<void> {
  app.get('/legend', { schema: contract('get', '/legend') }, async (_req, reply) => {
    const items = await ctx.cache.getOrLoad(LEGEND_CACHE, `${LEGEND_VERSION}:all`, async () =>
      (await findLegend(ctx.db)).map((r) => ({
        code: r.code,
        label: r.label,
        minRatio: toNumber(r.minRatio),
        maxRatio: toNumber(r.maxRatio),
        color: r.color,
        sortOrder: r.sortOrder,
      })),
    );
    reply.header('cache-control', 'public, max-age=3600');
    return { items };
  });

  app.post('/calculations', { schema: contract('post', '/calculations') }, async (req, reply) => {
    const userId = currentContext()?.userId;
    const outcome = await calculations.request(
      req.body as CalculationInput,
      userId !== undefined && UUID.test(userId) ? userId : undefined,
    );
    const location = `/api/v1/calculations/${outcome.calculation.calculationId}`;
    switch (outcome.kind) {
      case 'cached':
        return reply.status(200).send(outcome.calculation);
      case 'computed':
        return reply.status(201).header('location', location).send(outcome.calculation);
      case 'running':
        return reply.status(202).header('location', location).header('retry-after', '1').send(outcome.calculation);
    }
  });

  app.get('/calculations/:id', { schema: contract('get', '/calculations/{id}') }, async (req) =>
    calculations.get((req.params as { id: string }).id),
  );

  // Sent pre-serialised and gzipped (about 5 000 cells): no response schema on this route; the
  // contract tests validate the body against the OpenAPI document.
  const { response: _resultsResponse, ...resultsSchema } = contract('get', '/calculations/{id}/results');
  app.get('/calculations/:id/results', { schema: resultsSchema }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const calculation = await calculations.get(id);
    if (calculation.status !== 'done') {
      throw new ConflictError(`The calculation is ${calculation.status}.`, { type: PROBLEM.calculationNotDone });
    }
    // A finished map never changes: kept until the calculation expires (purged then).
    const ttlS = Math.min(86_400, (Date.parse(calculation.expiresAt) - Date.now()) / 1000);
    const body = await ctx.cache.getOrLoad({ ...RESULTS_CACHE, ttlS }, `${LEGEND_VERSION}:${id}`, async () => {
      const rows = await findResults(ctx.db, id);
      const snapshot = ctx.timetables.current(calculation.cityCode);
      return JSON.stringify({
        calculationId: id,
        resolution: snapshot?.cells.resolution ?? 9,
        cells: rows.map((r) => ({
          h3: r.h3Index,
          transitS: r.transitS,
          carS: r.carS,
          ratio: toNumber(r.ratio),
          class: r.classCode,
        })),
      });
    });
    reply
      .type('application/json')
      .header('cache-control', 'public, max-age=86400, immutable')
      .header('vary', 'accept-encoding');
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      return reply.header('content-encoding', 'gzip').send(gzipSync(body));
    }
    return reply.send(body);
  });

  app.get('/admin/car-routing', { schema: contract('get', '/admin/car-routing') }, async () => {
    requireAdmin();
    const cities = await ctx.cities.refresh().catch(() => ctx.cities.known() ?? []);
    return { items: await ctx.carRouting.list(cities) };
  });

  app.put('/admin/car-routing/:cityCode', { schema: contract('put', '/admin/car-routing/{cityCode}') }, async (req) => {
    requireAdmin();
    const { cityCode } = req.params as { cityCode: string };
    return ctx.carRouting.set(cityCode, (req.body as { osrmUrl: string }).osrmUrl);
  });

  app.delete(
    '/admin/car-routing/:cityCode',
    { schema: contract('delete', '/admin/car-routing/{cityCode}') },
    async (req) => {
      requireAdmin();
      return ctx.carRouting.reset((req.params as { cityCode: string }).cityCode);
    },
  );
}
