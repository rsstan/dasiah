// A small read-through cache in Redis for hot answers (docs/plan.md B.6). Each service has its own
// key prefix, like its own schema in PostgreSQL. The cache is an optimisation only: without
// REDIS_URL, or while Redis is down, every lookup computes the answer (and counts an error), so a
// service never fails because of its cache.
import { createClient, type RedisClientType } from 'redis';
import type { Logger } from './logger.ts';
import { cacheRequests } from './metrics.ts';

export interface CacheOptions {
  /** redis://host:port; undefined = no cache. */
  readonly url: string | undefined;
  /** Key prefix, the service name. */
  readonly prefix: string;
  readonly logger: Logger;
}

/** One cached kind of answer and its lifetime, e.g. `{ name: 'cities', ttlS: 300 }`. */
export interface CacheEntry {
  readonly name: string;
  readonly ttlS: number;
}

export class Cache {
  private readonly client: RedisClientType | undefined;
  private readonly prefix: string;
  private readonly logger: Logger;

  private constructor(client: RedisClientType | undefined, prefix: string, logger: Logger) {
    this.client = client;
    this.prefix = prefix;
    this.logger = logger;
  }

  /** Connects in the background: a start without Redis is a start without cache. */
  static create({ url, prefix, logger }: CacheOptions): Cache {
    if (url === undefined || url === '') {
      logger.info('no REDIS_URL: answers are not cached');
      return new Cache(undefined, prefix, logger);
    }
    const client: RedisClientType = createClient({
      url,
      // A command while disconnected fails at once instead of waiting in a queue.
      disableOfflineQueue: true,
      socket: { connectTimeout: 2_000, reconnectStrategy: (n: number) => Math.min(n * 200, 5_000) },
    });
    client.on('error', (error: Error) => logger.warn({ err: error }, 'redis error'));
    client.connect().catch((error: unknown) => logger.warn({ err: error }, 'redis not reachable, caching off for now'));
    return new Cache(client, prefix, logger);
  }

  private key(entry: CacheEntry, id: string): string {
    return `${this.prefix}:${entry.name}:${id}`;
  }

  /**
   * The cached answer, or `load()` stored for `entry.ttlS` seconds. Values are JSON. `keep` decides
   * whether a computed answer is stored (e.g. not a fallback answer).
   */
  async getOrLoad<T>(
    entry: CacheEntry,
    id: string,
    load: () => Promise<T>,
    keep: (value: T) => boolean = () => true,
  ): Promise<T> {
    const client = this.client;
    if (client === undefined) {
      return load();
    }
    const key = this.key(entry, id);
    let cached: string | null;
    try {
      if (!client.isReady) {
        throw new Error('redis not connected');
      }
      cached = await client.get(key);
    } catch (error) {
      cacheRequests.inc({ cache: entry.name, result: 'error' });
      this.logger.debug({ err: error, cache: entry.name }, 'cache lookup failed, answer computed');
      return load();
    }
    if (cached !== null) {
      cacheRequests.inc({ cache: entry.name, result: 'hit' });
      return JSON.parse(cached) as T;
    }
    cacheRequests.inc({ cache: entry.name, result: 'miss' });
    const value = await load();
    if (value !== undefined && keep(value)) {
      client
        .set(key, JSON.stringify(value), { expiration: { type: 'EX', value: Math.max(1, Math.round(entry.ttlS)) } })
        .catch((error: unknown) => this.logger.debug({ err: error, cache: entry.name }, 'cache store failed'));
    }
    return value;
  }

  /** Forgets answers, e.g. after a change of the data behind them. */
  async invalidate(entry: CacheEntry, ...ids: string[]): Promise<void> {
    if (this.client === undefined || ids.length === 0) {
      return;
    }
    try {
      await this.client.del(ids.map((id) => this.key(entry, id)));
    } catch (error) {
      // The answer may be served stale until it expires; say so.
      this.logger.warn({ err: error, cache: entry.name }, 'cache invalidation failed; answers expire with their TTL');
    }
  }

  /** Whether answers can be cached right now (Redis configured and connected). */
  get isReady(): boolean {
    return this.client?.isReady === true;
  }

  async close(): Promise<void> {
    const client = this.client;
    if (client === undefined || !client.isOpen) {
      return;
    }
    // A client still trying to connect would wait for the connection before closing.
    if (client.isReady) {
      await client.close().catch(() => client.destroy());
    } else {
      client.destroy();
    }
  }
}
