// Getting timetables into memory: at start-up for every city transit-data lists, again in retry
// rounds (cities added later, loads that failed), and on transit.feed.activated.v1 (consumer,
// inbox transaction).
import { databaseOf, type Database, type EventHandlers, type Logger } from '@heatmap/common';
import { recordSnapshot } from '../repositories/snapshots.ts';
import type { TimetableStore } from './store.ts';
import type { TransitClient } from './transit-client.ts';

export class TimetableLoader {
  private readonly store: TimetableStore;
  private readonly transit: TransitClient;
  private readonly logger: Logger;

  constructor(store: TimetableStore, transit: TransitClient, logger: Logger) {
    this.store = store;
    this.transit = transit;
    this.logger = logger;
  }

  /**
   * Loads the active feed of every city that has no timetable yet. A city without an active
   * feed, or whose load fails, is skipped with a log line; the service starts anyway, readiness
   * reports what is loaded, and `retryMissing` tries again later.
   */
  async loadAll(cities: readonly string[], db: Database, retry = false): Promise<void> {
    for (const city of cities) {
      if (this.store.current(city) !== undefined) {
        continue;
      }
      try {
        const feed = await this.transit.activeFeed(city);
        if (feed === undefined) {
          this.logger[retry ? 'debug' : 'warn']({ city }, 'no active feed for the city yet');
          continue;
        }
        const snapshot = await this.store.build(feed);
        if (this.store.current(city) !== undefined) {
          continue; // the activation event was faster; never replace a newer snapshot
        }
        await recordSnapshot(db, snapshot);
        this.store.install(snapshot);
      } catch (error) {
        this.logger[retry ? 'warn' : 'error'](
          { city, err: error },
          retry
            ? 'timetable of the city could not be loaded, will retry'
            : 'timetable of the city could not be loaded at start-up',
        );
      }
    }
  }

  /**
   * Keeps trying cities that still have no timetable (transit-data was down at start-up, a load
   * failed, or an admin added the city), every `intervalMs`, one round at a time. The city list
   * is asked for again in every round. Returns a function that stops it.
   */
  retryMissing(listCities: () => Promise<readonly string[]>, db: Database, intervalMs: number): () => void {
    let running = false;
    const round = async () => {
      const cities = await listCities().catch((error: unknown) => {
        this.logger.warn({ err: error }, 'city list of transit-data not available, will retry');
        return [];
      });
      const missing = cities.filter((c) => this.store.current(c) === undefined);
      if (missing.length > 0) {
        await this.loadAll(missing, db, true);
      }
    };
    const timer = setInterval(() => {
      if (running) {
        return;
      }
      running = true;
      void round().finally(() => {
        running = false;
      });
    }, intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  /**
   * Consumer of transit.feed.activated.v1: build, record (same transaction as the inbox row) and,
   * once that is committed, install. Installing earlier would serve a feed version that has no
   * snapshot row yet, or never gets one when the commit fails.
   */
  handlers(accepts: (city: string) => boolean): EventHandlers {
    return {
      'transit.feed.activated.v1': async (event, tx, afterCommit) => {
        const feed = event.data;
        if (!accepts(feed.cityCode)) {
          this.logger.info({ city: feed.cityCode }, 'feed of a city this instance does not serve; ignored');
          return;
        }
        const current = this.store.current(feed.cityCode);
        if (current !== undefined && current.feedVersionId === feed.feedVersionId) {
          await recordSnapshot(databaseOf(tx), current);
          return;
        }
        // On failure this throws: the message is retried and the previous snapshot keeps serving.
        const snapshot = await this.store.build(feed);
        await recordSnapshot(databaseOf(tx), snapshot);
        afterCommit(() => this.store.install(snapshot));
      },
    };
  }
}
