// Environment of the transit-data service, validated at start-up (the process stops on any problem).
import {
  baseConfigSchema,
  cacheConfigSchema,
  databaseConfigSchema,
  loadConfig,
  messagingConfigSchema,
  z,
} from '@heatmap/common';

export const configSchema = baseConfigSchema
  .extend(databaseConfigSchema.shape)
  .extend(messagingConfigSchema.shape)
  .extend(cacheConfigSchema.shape)
  .extend({
    /** Raw archives and timetable artifacts. `s3` comes with the cloud deployment. */
    STORAGE_DRIVER: z.enum(['fs']).default('fs'),
    STORAGE_PATH: z.string().default('./data/storage'),
    DOWNLOAD_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(300_000),
    /** Largest archive that is accepted; 0 = no limit. */
    MAX_DOWNLOAD_BYTES: z.coerce.number().int().min(0).default(0),
    /** Limit of one statement of an import; 0 = none (a city-size feed takes many minutes). */
    IMPORT_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(0),
    /**
     * Share of stops outside the city bounds above which an import is refused (wrong feed for the
     * city?); 1 = never, the share is only logged as a warning.
     */
    MAX_STOPS_OUTSIDE_SHARE: z.coerce.number().min(0).max(1).default(1),
    /** Nominatim instance for the boundary of a city the admin adds (usage policy: 1 request/s). */
    BOUNDARY_SEARCH_URL: z.url({ protocol: /^https?$/ }).default('https://nominatim.openstreetmap.org'),
    BOUNDARY_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
    /** Largest grid of a new city: a city, not a region (about 5 300 cells for Warsaw at resolution 9). */
    MAX_GRID_CELLS: z.coerce.number().int().min(1).default(30_000),
    TRUST_PROXY: z.stringbool().default(true),
  });

export type Config = z.infer<typeof configSchema>;

export function loadServiceConfig(env: Record<string, string | undefined> = process.env): Config {
  return loadConfig(configSchema, env);
}
