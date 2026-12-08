// Environment of the accessibility service, validated at start-up (the process stops on any problem).
import { availableParallelism } from 'node:os';
import {
  baseConfigSchema,
  cacheConfigSchema,
  databaseConfigSchema,
  loadConfig,
  messagingConfigSchema,
  z,
} from '@heatmap/common';
import { DEFAULT_CAR_TRAFFIC, parseTrafficProfile } from './car/traffic.ts';

const httpUrl = z.url({ protocol: /^https?$/ });

export const configSchema = baseConfigSchema
  .extend(databaseConfigSchema.shape)
  .extend(messagingConfigSchema.shape)
  .extend(cacheConfigSchema.shape)
  .extend({
    TRANSIT_URL: httpUrl,
    /**
     * Limit to these cities (comma-separated codes); empty = every enabled city of transit-data,
     * including the ones an admin adds later.
     */
    CITIES: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((c) => c.trim())
          .filter((c) => c !== ''),
      )
      .pipe(z.array(z.string().regex(/^[a-z]{3}$/))),
    /** Timetables of single dates kept in memory (per city and feed version), least recently used out. */
    TIMETABLE_CACHE_SIZE: z.coerce.number().int().min(1).default(6),
    TRANSIT_TIMEOUT_MS: z.coerce.number().int().min(100).default(30_000),
    /** Own OSRM servers per city: `waw=http://osrm-waw:5000,vno=...` (car/routing.ts for the order). */
    OSRM_URLS: z
      .string()
      .default('')
      .transform((v, ctx) => {
        const urls: Record<string, string> = {};
        for (const pair of v
          .split(',')
          .map((p) => p.trim())
          .filter((p) => p !== '')) {
          const match = /^([a-z]{3})=(https?:\/\/\S+)$/.exec(pair);
          if (match?.[1] === undefined || match[2] === undefined) {
            ctx.addIssue({ code: 'custom', message: 'city=url pairs, e.g. waw=http://osrm-waw:5000' });
            return z.NEVER;
          }
          urls[match[1]] = match[2];
        }
        return urls;
      }),
    /** For cities without their own server, e.g. https://router.project-osrm.org; unset = none. */
    OSRM_DEFAULT_URL: z.preprocess((v) => (v === '' ? undefined : v), httpUrl.optional()),
    /** Pacing towards the default (public) server: one request at a time, one per second. */
    OSRM_DEFAULT_PARALLEL: z.coerce.number().int().min(1).default(1),
    OSRM_DEFAULT_MIN_INTERVAL_MS: z.coerce.number().int().min(0).default(1_000),
    OSRM_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
    OSRM_CHUNK_SIZE: z.coerce.number().int().min(1).max(1_000).default(500),
    OSRM_PARALLEL: z.coerce.number().int().min(1).default(4),
    /** Minimum gap between requests to an own OSRM server, per city. */
    OSRM_MIN_INTERVAL_MS: z.coerce.number().int().min(0).default(0),
    /** car_s = round(duration x factor x traffic(hour)) + overhead (docs/05-algorithms.md#7). */
    CAR_TIME_FACTOR: z.coerce.number().min(0.1).max(5).default(1),
    /** Walk to the car, parking search and walk from the parking place, seconds. */
    CAR_OVERHEAD_S: z.coerce.number().int().min(0).default(300),
    /** Traffic factor by departure hour, e.g. `0-7:1.0,7-10:1.7,...,22-24:1.0` (car/traffic.ts). */
    CAR_TRAFFIC: z
      .string()
      .default(DEFAULT_CAR_TRAFFIC)
      .transform((v, ctx) => {
        try {
          return parseTrafficProfile(v === '' ? DEFAULT_CAR_TRAFFIC : v);
        } catch (error) {
          ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : String(error) });
          return z.NEVER;
        }
      }),
    /** Bump when the method changes, so old cached maps are not reused (docs/05-algorithms.md#8). */
    // 2: one footpath after a trip, never two (RAPTOR fix of 2026-11-24).
    // 3: grids at H3 resolution 10 (docs/plan.md B.5b, 2026-12-07): maps at 9 are not reused.
    // 4: access stops by mode (B.5c). 5: car time with traffic by hour and parking (B.5e).
    ALGO_VERSION: z.coerce.number().int().min(1).default(5),
    /** Bulkhead: calculations at once (default: CPU cores) and waiting in the queue. */
    MAX_PARALLEL_CALCS: z.coerce.number().int().min(1).default(availableParallelism()),
    MAX_QUEUED_CALCS: z.coerce
      .number()
      .int()
      .min(0)
      .default(availableParallelism() * 2),
    PURGE_INTERVAL_MS: z.coerce.number().int().min(1_000).default(600_000),
    /** How often cities without a timetable are tried again. */
    TIMETABLE_RETRY_MS: z.coerce.number().int().min(100).default(30_000),
    TRUST_PROXY: z.stringbool().default(true),
  });

export type Config = z.infer<typeof configSchema>;

export function loadServiceConfig(env: Record<string, string | undefined> = process.env): Config {
  return loadConfig(configSchema, env);
}
