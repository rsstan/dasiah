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

const toNumber = (v: string | null): number | null => (v === null ? null : Number(v));

export async function registerRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  calculations: CalculationService,
): Promise<void> {
  app.get('/legend', { schema: contract('get', '/legend') }, async (_req, reply) => {
    const rows = await findLegend(ctx.db);
    reply.header('cache-control', 'public, max-age=3600');
    return {
      items: rows.map((r) => ({
        code: r.code,
        label: r.label,
        minRatio: toNumber(r.minRatio),
        maxRatio: toNumber(r.maxRatio),
        color: r.color,
        sortOrder: r.sortOrder,
      })),
    };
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
    const rows = await findResults(ctx.db, id);
    const snapshot = ctx.timetables.current(calculation.cityCode);
    const body = JSON.stringify({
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
