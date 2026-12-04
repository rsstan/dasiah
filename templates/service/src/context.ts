// Everything handlers, use cases and consumers need; created once in app.ts.
import type { Database, Logger, OutboxPublisher, Pool } from '@heatmap/common';
import type { Config } from './config.ts';

export interface AppContext {
  readonly config: Config;
  readonly logger: Logger;
  readonly pool: Pool;
  /** Drizzle; the tables of schema __SCHEMA__ are described in repositories/schema.ts. */
  readonly db: Database;
  readonly outbox: OutboxPublisher;
}
