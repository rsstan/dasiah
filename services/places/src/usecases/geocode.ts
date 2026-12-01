// GET /geocode: answer from places.geocode_cache when fresh; otherwise ask the geocoder and keep
// its best answer; if the geocoder is unavailable, fall back to the cache even when expired
// (fallback pattern), and only then answer 503. The query text is never logged (it may be an
// address).
import { NotFoundError, ServiceUnavailableError } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import type { Candidate } from '../geocoding/geocoder.ts';
import { findCachedAnswer, storeAnswer, type CachedAnswer } from '../repositories/geocode-cache.ts';

export const MAX_CANDIDATES = 5;

/** Cache key: lower case, trimmed, inner whitespace collapsed (matches geocode_cache_norm). */
export function normaliseQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function geocode(ctx: AppContext, cityCode: string, q: string): Promise<{ items: Candidate[] }> {
  const bounds = await ctx.cities.bounds(cityCode).catch((error: unknown) => {
    throw new ServiceUnavailableError('The list of cities is not available right now.', 10, {}, { cause: error });
  });
  if (bounds === undefined) {
    throw new NotFoundError(`Unknown city ${cityCode}.`, { type: '/problems/unknown-city' });
  }
  const norm = normaliseQuery(q);
  const cached = await findCachedAnswer(ctx.db, cityCode, norm);
  const fromCache = (row: CachedAnswer) => ({ items: [{ displayName: row.displayName, lat: row.lat, lon: row.lon }] });
  if (cached?.fresh === true) {
    return fromCache(cached);
  }

  let candidates: Candidate[];
  try {
    candidates = await ctx.geocoder.search(q.trim(), bounds, MAX_CANDIDATES);
  } catch (error) {
    if (cached !== undefined) {
      ctx.logger.warn({ city: cityCode, err: error }, 'geocoder unavailable, answered from an expired cache entry');
      return fromCache(cached);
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
  return { items: candidates };
}
