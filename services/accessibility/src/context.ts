// Everything handlers, use cases and consumers need; created once in app.ts.
import type { Database, Logger, OutboxPublisher } from '@heatmap/common';
import type { CarRouting } from './car/routing.ts';
import type { Config } from './config.ts';
import type { CityDirectory } from './timetables/cities.ts';
import type { TimetableStore } from './timetables/store.ts';

export interface AppContext {
  readonly config: Config;
  readonly logger: Logger;
  readonly db: Database;
  readonly outbox: OutboxPublisher;
  readonly timetables: TimetableStore;
  /** Cities served (transit-data's list). */
  readonly cities: CityDirectory;
  /** OSRM server per city. */
  readonly carRouting: CarRouting;
}
