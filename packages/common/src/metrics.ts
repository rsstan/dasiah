// Prometheus metrics of the process (prom-client), served at GET /metrics by every service and the
// gateway (server.ts), inside the network only. Prometheus of the optional profile `monitoring`
// scrapes them and labels each target with its service (infra/monitoring/prometheus).
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

export const metrics = new Registry();

// CPU, memory (heap, resident), event-loop lag, garbage collection, open handles of the process.
collectDefaultMetrics({ register: metrics });

/** Answers by route template (`/places/:id`, never the raw URL), method and status. */
export const httpRequests = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of answered HTTP requests by method, route template and status code.',
  labelNames: ['method', 'route', 'status'] as const,
  // From a cached answer (a few ms) to a computed map (seconds).
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [metrics],
});

/** Lookups of the Redis caches (cache.ts): hit, miss, or error (Redis unavailable, answer computed). */
export const cacheRequests = new Counter({
  name: 'cache_requests_total',
  help: 'Cache lookups by cache name and result (hit, miss, error).',
  labelNames: ['cache', 'result'] as const,
  registers: [metrics],
});
