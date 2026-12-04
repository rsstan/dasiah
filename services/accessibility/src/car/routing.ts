// Which OSRM server gives the car times of a city (docs/plan.md B.5), in this order:
//   1. the address the admin set (table car_routing);
//   2. the configuration, OSRM_URLS (own servers, e.g. waw=http://osrm-waw:5000);
//   3. OSRM_DEFAULT_URL, the public demo server, paced to one request at a time;
//   4. none: maps of the city cannot be computed (503 car-routing-unavailable).
// One client per city and address, so its circuit breaker and pacing survive between maps.
import type { Database, Logger } from '@heatmap/common';
import type { AccessibilityApi } from '@heatmap/contracts';
import type { Config } from '../config.ts';
import { deleteCarRouting, findCarRouting, saveCarRouting } from '../repositories/car-routing.ts';
import { OsrmClient } from './osrm.ts';

export type CarRoutingView = AccessibilityApi.components['schemas']['CarRouting'];
type Source = CarRoutingView['source'];

export class CarRouting {
  private readonly db: Database;
  private readonly config: Config;
  private readonly logger: Logger;
  private readonly clients = new Map<string, OsrmClient>();

  constructor(db: Database, config: Config, logger: Logger) {
    this.db = db;
    this.config = config;
    this.logger = logger;
  }

  private resolve(city: string, chosen: ReadonlyMap<string, string>): { url: string | null; source: Source } {
    const admin = chosen.get(city);
    if (admin !== undefined) {
      return { url: admin, source: 'admin' };
    }
    const configured = this.config.OSRM_URLS[city];
    if (configured !== undefined) {
      return { url: configured, source: 'configuration' };
    }
    if (this.config.OSRM_DEFAULT_URL !== undefined) {
      return { url: this.config.OSRM_DEFAULT_URL, source: 'default' };
    }
    return { url: null, source: 'none' };
  }

  /** The OSRM client for a city's next map; undefined when the city has no car routing. */
  async clientFor(city: string): Promise<OsrmClient | undefined> {
    const { url, source } = this.resolve(city, await findCarRouting(this.db));
    if (url === null) {
      return undefined;
    }
    const key = `${city} ${url}`;
    let client = this.clients.get(key);
    if (client === undefined) {
      // The public demo server allows about one request per second; own servers take more.
      const shared = source === 'default';
      client = new OsrmClient(city, url, this.logger, {
        chunkSize: this.config.OSRM_CHUNK_SIZE,
        parallel: shared ? this.config.OSRM_DEFAULT_PARALLEL : this.config.OSRM_PARALLEL,
        minIntervalMs: shared ? this.config.OSRM_DEFAULT_MIN_INTERVAL_MS : this.config.OSRM_MIN_INTERVAL_MS,
        timeoutMs: this.config.OSRM_TIMEOUT_MS,
        factor: this.config.CAR_TIME_FACTOR,
        overheadS: this.config.CAR_OVERHEAD_S,
      });
      this.clients.set(key, client);
    }
    return client;
  }

  async list(cities: readonly string[]): Promise<CarRoutingView[]> {
    const chosen = await findCarRouting(this.db);
    return cities.map((cityCode) => {
      const { url, source } = this.resolve(cityCode, chosen);
      return { cityCode, osrmUrl: url, source };
    });
  }

  async set(city: string, osrmUrl: string): Promise<CarRoutingView> {
    await saveCarRouting(this.db, city, osrmUrl.replace(/\/+$/, ''));
    this.logger.info({ city, osrm_url: osrmUrl }, 'car routing of the city set');
    return (await this.list([city]))[0] as CarRoutingView;
  }

  async reset(city: string): Promise<CarRoutingView> {
    await deleteCarRouting(this.db, city);
    this.logger.info({ city }, 'car routing of the city reset');
    return (await this.list([city]))[0] as CarRoutingView;
  }
}
