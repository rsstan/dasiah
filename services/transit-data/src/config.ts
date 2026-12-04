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
    /** Raw archives and timetable artifacts: a directory (`fs`) or a bucket (`s3`, src/storage.ts). */
    STORAGE_DRIVER: z.enum(['fs', 's3']).default('fs'),
    STORAGE_PATH: z.string().default('./data/storage'),
    /** S3-compatible object storage (STORAGE_DRIVER=s3), e.g. https://nbg1.your-objectstorage.com */
    S3_ENDPOINT: z.preprocess((v) => (v === '' ? undefined : v), z.url({ protocol: /^https?$/ }).optional()),
    S3_REGION: z.string().default('nbg1'),
    S3_BUCKET: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
        .optional(),
    ),
    S3_ACCESS_KEY_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
    S3_SECRET_ACCESS_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
    /** https://host/bucket/key addressing (local test servers); Hetzner works either way. */
    S3_FORCE_PATH_STYLE: z.stringbool().default(false),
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
  })
  .superRefine((c, ctx) => {
    if (c.STORAGE_DRIVER !== 's3') {
      return;
    }
    for (const name of ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      if (c[name] === undefined) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'missing (required with STORAGE_DRIVER=s3)' });
      }
    }
  });

export type Config = z.infer<typeof configSchema>;

export function loadServiceConfig(env: Record<string, string | undefined> = process.env): Config {
  return loadConfig(configSchema, env);
}
