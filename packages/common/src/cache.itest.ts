import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Cache } from './cache.ts';
import { cacheRequests } from './metrics.ts';
import { captureLogger } from './test-support.ts';

let redis: StartedTestContainer;
let cache: Cache;
const { logger } = captureLogger('cache');

/** How often a cache answered with this result so far. */
async function count(name: string, result: string): Promise<number> {
  const metric = await cacheRequests.get();
  return metric.values.find((v) => v.labels['cache'] === name && v.labels['result'] === result)?.value ?? 0;
}

async function until(what: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await condition()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  redis = await new GenericContainer('redis:8.8.4-alpine')
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
    .start();
  cache = Cache.create({ url: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`, prefix: 'test', logger });
  await until('the cache to connect', () => cache.isReady);
}, 120_000);

afterAll(async () => {
  await cache?.close();
  await redis?.stop();
});

describe('cache', () => {
  const cities = { name: 'cities', ttlS: 60 };

  it('computes once, then answers from Redis; counts the miss and the hits', async () => {
    const [misses, hits] = [await count('cities', 'miss'), await count('cities', 'hit')];
    let loads = 0;
    const load = async () => ({ items: ['waw'], load: ++loads });
    expect(await cache.getOrLoad(cities, 'enabled', load)).toEqual({ items: ['waw'], load: 1 });
    await until(
      'the answer to be stored',
      async () => (await count('cities', 'hit')) > hits || (await cache.getOrLoad(cities, 'enabled', load)).load === 1,
    );
    expect(await cache.getOrLoad(cities, 'enabled', load)).toEqual({ items: ['waw'], load: 1 });
    expect(loads).toBe(1);
    expect(await count('cities', 'miss')).toBe(misses + 1);
    expect(await count('cities', 'hit')).toBeGreaterThan(hits);
  });

  it('forgets an answer when invalidated', async () => {
    let version = 1;
    const load = async () => version;
    expect(await cache.getOrLoad(cities, 'v', load)).toBe(1);
    version = 2;
    await until('the answer to be stored', async () => (await cache.getOrLoad(cities, 'v', load)) === 1);
    await cache.invalidate(cities, 'v');
    expect(await cache.getOrLoad(cities, 'v', load)).toBe(2);
  });

  it('expires an answer after its time to live', async () => {
    const short = { name: 'short', ttlS: 1 };
    let value = 'old';
    expect(await cache.getOrLoad(short, 'x', async () => value)).toBe('old');
    value = 'new';
    expect(await cache.getOrLoad(short, 'x', async () => value)).toBe('old');
    await until('the answer to expire', async () => (await cache.getOrLoad(short, 'x', async () => value)) === 'new');
  });

  it('keeps answering without Redis: no URL, or Redis unreachable (counted as errors)', async () => {
    const none = Cache.create({ url: undefined, prefix: 'test', logger });
    expect(none.isReady).toBe(false);
    expect(await none.getOrLoad(cities, 'a', async () => 7)).toBe(7);
    const down = Cache.create({ url: 'redis://127.0.0.1:1', prefix: 'test', logger });
    const errors = await count('cities', 'error');
    expect(await down.getOrLoad(cities, 'a', async () => 8)).toBe(8);
    expect(await count('cities', 'error')).toBe(errors + 1);
    await down.invalidate(cities, 'a'); // no throw
    await down.close();
  });
});
