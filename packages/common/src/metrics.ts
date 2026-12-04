// Prometheus metrics of the process (prom-client). One registry per process; the HTTP endpoint
// that serves it comes with the monitoring (docs/plan.md B.7).
import { Counter, Registry } from 'prom-client';

export const metrics = new Registry();

/** Lookups of the Redis caches (cache.ts): hit, miss, or error (Redis unavailable, answer computed). */
export const cacheRequests = new Counter({
  name: 'cache_requests_total',
  help: 'Cache lookups by cache name and result (hit, miss, error).',
  labelNames: ['cache', 'result'] as const,
  registers: [metrics],
});
