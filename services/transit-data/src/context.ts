// Everything handlers and use cases need; created once in app.ts.
import type { Cache, Database, Logger, OutboxPublisher, Pool } from '@heatmap/common';
import type { BoundarySearch } from './boundaries/nominatim.ts';
import type { Config } from './config.ts';
import type { Storage } from './storage.ts';

export interface AppContext {
  readonly config: Config;
  readonly logger: Logger;
  /** For COPY into staging, which needs the driver's connection; everything else uses `db`. */
  readonly pool: Pool;
  readonly db: Database;
  readonly outbox: OutboxPublisher;
  readonly storage: Storage;
  /** Boundaries of cities by name (OpenStreetMap), for the admin. */
  readonly boundaries: BoundarySearch;
  /** Hot answers in Redis (usecases/cities.ts: the city list). */
  readonly cache: Cache;
}
