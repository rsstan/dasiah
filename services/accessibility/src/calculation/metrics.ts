// Metrics of the maps (Prometheus, the shared registry of @heatmap/common): how many are asked
// for and how they end, and how long a computed one takes.
import { Counter, Histogram } from 'prom-client';
import { metrics } from '@heatmap/common';

/** cached: answered from an earlier map; computed: new; running: the same map is being computed; failed. */
export const calculationsTotal = new Counter({
  name: 'calculations_total',
  help: 'Map requests by city and outcome (cached, computed, running, failed).',
  labelNames: ['city', 'outcome'] as const,
  registers: [metrics],
});

export const calculationDuration = new Histogram({
  name: 'calculation_duration_seconds',
  help: 'Time to compute a new map (RAPTOR and OSRM, results stored), by city.',
  labelNames: ['city'] as const,
  buckets: [0.25, 0.5, 1, 2, 3, 5, 8, 13, 20, 30, 60],
  registers: [metrics],
});
