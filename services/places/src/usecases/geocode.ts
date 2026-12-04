// GET /geocode: answer from Redis (every candidate, per city and query, B.6); else from
// places.geocode_cache when fresh; otherwise ask the geocoder and keep
// its best answer; if the geocoder is unavailable, fall back to the cache even when expired
// (fallback pattern), and only then answer 503. The query text is never logged (it may be an
// address).
import { createHash } from 'node:crypto';
import { NotFoundError, ServiceUnavailableError } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import type { BoundingBox, Candidate } from '../geocoding/geocoder.ts';
import { findCachedAnswer, storeAnswer, type CachedAnswer } from '../repositories/geocode-cache.ts';

export const MAX_CANDIDATES = 5;

/** Cache key: lower case, trimmed, inner whitespace collapsed (matches geocode_cache_norm). */
export function normaliseQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Answers of the geocoder per city and query; the query is hashed, so no address is a key. */
export const GEOCODE_CACHE = { name: 'geocode', ttlS: 86_400 } as const;

interface Answer {
  readonly items: Candidate[];
  /** An expired database entry served while the geocoder is down: not worth caching. */
  readonly fallback: boolean;
}

export async function geocode(ctx: AppContext, cityCode: string, q: string): Promise<{ items: Candidate[] }> {
  const bounds = await ctx.cities.bounds(cityCode).catch((error: unknown) => {
    throw new ServiceUnavailableError('The list of cities is not available right now.', 10, {}, { cause: error });
  });
  if (bounds === undefined) {
    throw new NotFoundError(`Unknown city ${cityCode}.`, { type: '/problems/unknown-city' });
  }
  const norm = normaliseQuery(q);
  const key = `${cityCode}:${createHash('sha256').update(norm).digest('hex')}`;
  const answer = await ctx.cache.getOrLoad(
    { ...GEOCODE_CACHE, ttlS: Math.min(GEOCODE_CACHE.ttlS, ctx.config.GEOCODE_CACHE_TTL_S) },
    key,
    () => lookUp(ctx, cityCode, q, norm, bounds),
    (a) => !a.fallback,
  );
  return { items: answer.items };
}

/** The database cache when fresh; otherwise the geocoder; with the geocoder down, an expired entry. */
async function lookUp(
  ctx: AppContext,
  cityCode: string,
  q: string,
  norm: string,
  bounds: BoundingBox,
): Promise<Answer> {
  const cached = await findCachedAnswer(ctx.db, cityCode, norm);
  const fromCache = (row: CachedAnswer, fallback: boolean): Answer => ({
    items: [{ displayName: row.displayName, lat: row.lat, lon: row.lon }],
    fallback,
  });
  if (cached?.fresh === true) {
    return fromCache(cached, false);
  }

  let candidates: Candidate[];
  try {
    candidates = await ctx.geocoder.search(q.trim(), bounds, MAX_CANDIDATES);
  } catch (error) {
    if (cached !== undefined) {
      ctx.logger.warn({ city: cityCode, err: error }, 'geocoder unavailable, answered from an expired cache entry');
      return fromCache(cached, true);
    }
    throw new ServiceUnavailableError(
      'Address search is unavailable right now.',
      30,
      { type: '/problems/geocoder-unavailable' },
      {
        cause: error,
      },
    );
  }

  const best = candidates[0];
  if (best !== undefined) {
    await storeAnswer(ctx.db, {
      cityCode,
      queryNorm: norm,
      displayName: best.displayName,
      location: { lat: best.lat, lon: best.lon },
      provider: ctx.geocoder.provider,
      ttlS: ctx.config.GEOCODE_CACHE_TTL_S,
    });
  }
  ctx.logger.info({ city: cityCode, candidates: candidates.length }, 'geocoded');
  return { items: candidates, fallback: false };
}
