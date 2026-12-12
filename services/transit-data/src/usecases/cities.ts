// Cities for the admin: find a boundary by name, add a city with its grid, rename or hide it,
// add the GTFS feed sources of a city (docs/plan.md B.5).
import {
  ConflictError,
  databaseError,
  NotFoundError,
  ServiceUnavailableError,
  transaction,
  UnprocessableError,
} from '@heatmap/common';
import type { TransitDataApi } from '@heatmap/contracts';
import type { BoundaryCandidate } from '../boundaries/nominatim.ts';
import type { AppContext } from '../context.ts';
import { estimatedCells, gridCells, type GeoJsonArea } from '../domain/grid.ts';
import {
  insertCity,
  insertFeedSource,
  listAllCities,
  listEnabledCities,
  listFeedSources,
  replaceGrid,
  updateCity,
  type CityRow,
  type FeedSourceRecord,
} from '../repositories/cities.ts';

type Schemas = TransitDataApi.components['schemas'];
export type AdminCityView = Schemas['AdminCity'];
export type CreateCityInput = Schemas['CreateCityRequest'];
export type FeedSourceInput = Schemas['FeedSource'];

/** The active feed of a city row, as the API shows it. */
export function activeFeedOf(city: CityRow): Schemas['ActiveFeed'] | null {
  return city.feedVersionId === null || city.validFrom === null || city.validTo === null
    ? null
    : { feedVersionId: city.feedVersionId, cityCode: city.code, validFrom: city.validFrom, validTo: city.validTo };
}

/** A city as users see it (GET /cities). */
export function cityView(city: CityRow): Schemas['City'] {
  return {
    code: city.code,
    name: city.name,
    countryCode: city.countryCode,
    timezone: city.timezone,
    h3Resolution: city.h3Resolution,
    bounds: { west: city.west, south: city.south, east: city.east, north: city.north },
    activeFeed: activeFeedOf(city),
  };
}

/**
 * The city list users see (GET /cities), cached in Redis: every page load asks for it. It changes
 * when a feed is activated (active feed and validity) or an admin adds, renames, hides or shows a
 * city; each of those calls `forgetCities`. The TTL bounds staleness after a change made elsewhere
 * (the grid command, a direct database change).
 */
export const CITIES_CACHE = { name: 'cities', ttlS: 300 } as const;

export function enabledCities(ctx: AppContext): Promise<Schemas['City'][]> {
  return ctx.cache.getOrLoad(CITIES_CACHE, 'enabled', async () => (await listEnabledCities(ctx.db)).map(cityView));
}

export function forgetCities(ctx: AppContext): Promise<void> {
  return ctx.cache.invalidate(CITIES_CACHE, 'enabled');
}

function adminView(city: CityRow, sources: readonly FeedSourceRecord[]): AdminCityView {
  return {
    ...cityView(city),
    isEnabled: city.isEnabled,
    cellCount: city.cellCount,
    feedSources: sources
      .filter((s) => s.cityId === city.cityId)
      .map(({ code, name, url, license }) => ({ code, name, url, license })),
  };
}

export async function searchBoundaries(ctx: AppContext, query: string): Promise<BoundaryCandidate[]> {
  try {
    return await ctx.boundaries.search(query);
  } catch (error) {
    throw new ServiceUnavailableError(
      'The boundary search (OpenStreetMap Nominatim) is not available right now.',
      10,
      { type: '/problems/upstream-unavailable' },
      { cause: error },
    );
  }
}

export async function listAdminCities(ctx: AppContext): Promise<AdminCityView[]> {
  const [cities, sources] = await Promise.all([listAllCities(ctx.db), listFeedSources(ctx.db)]);
  return cities.map((c) => adminView(c, sources));
}

async function adminCity(ctx: AppContext, code: string): Promise<AdminCityView> {
  const city = (await listAdminCities(ctx)).find((c) => c.code === code);
  if (city === undefined) {
    throw new NotFoundError(`Unknown city ${code}.`);
  }
  return city;
}

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Stores the city and its grid in one transaction. */
export async function createCity(ctx: AppContext, input: CreateCityInput): Promise<AdminCityView> {
  if (!isTimeZone(input.timezone)) {
    throw new UnprocessableError(`${input.timezone} is not a time zone.`, { type: '/problems/unknown-time-zone' });
  }
  const resolution = input.h3Resolution ?? 10;
  const boundary = input.boundary as GeoJsonArea;
  const max = ctx.config.MAX_GRID_CELLS;
  const tooMany = (count: number) =>
    new UnprocessableError(
      `The boundary gives about ${count} cells at resolution ${resolution}; between 1 and ${max} are allowed (a city, not a region).`,
      { type: '/problems/bad-boundary' },
    );
  let cells;
  try {
    // A region would take minutes to grid: refused from its area first.
    const estimate = estimatedCells(boundary, resolution);
    if (estimate > max * 1.5) {
      throw tooMany(estimate);
    }
    cells = gridCells(boundary, resolution);
  } catch (error) {
    if (error instanceof UnprocessableError) {
      throw error;
    }
    throw new UnprocessableError(
      'The boundary is not a usable polygon.',
      { type: '/problems/bad-boundary' },
      { cause: error },
    );
  }
  if (cells.length === 0 || cells.length > max) {
    throw tooMany(cells.length);
  }
  const geoJson = JSON.stringify(input.boundary);
  try {
    await transaction(ctx.db, async (tx) => {
      const cityId = await insertCity(tx, {
        code: input.code,
        name: input.name,
        countryCode: input.countryCode,
        timezone: input.timezone,
        h3Resolution: resolution,
        boundaryGeoJson: geoJson,
      });
      await replaceGrid(tx, cityId, geoJson, cells);
    });
  } catch (error) {
    const db = databaseError(error);
    if (db?.code === '23505') {
      throw new ConflictError(`A city with the code ${input.code} exists already.`, { type: '/problems/city-exists' });
    }
    if (db?.code === '23514' || db?.code === 'XX000' || db?.code === '22023') {
      throw new UnprocessableError(
        'The boundary is not a valid area.',
        { type: '/problems/bad-boundary' },
        { cause: error },
      );
    }
    throw error;
  }
  await forgetCities(ctx);
  ctx.logger.info({ city: input.code, cells: cells.length, resolution }, 'city added');
  return adminCity(ctx, input.code);
}

export async function changeCity(
  ctx: AppContext,
  code: string,
  change: Schemas['UpdateCityRequest'],
): Promise<AdminCityView> {
  if (!(await updateCity(ctx.db, code, change))) {
    throw new NotFoundError(`Unknown city ${code}.`);
  }
  await forgetCities(ctx);
  ctx.logger.info({ city: code, ...change }, 'city changed');
  return adminCity(ctx, code);
}

export async function addFeedSource(
  ctx: AppContext,
  cityCode: string,
  input: FeedSourceInput,
): Promise<FeedSourceInput> {
  const city = (await listAllCities(ctx.db)).find((c) => c.code === cityCode);
  if (city === undefined) {
    throw new NotFoundError(`Unknown city ${cityCode}.`);
  }
  try {
    await insertFeedSource(ctx.db, { cityId: city.cityId, ...input });
  } catch (error) {
    if (databaseError(error)?.code === '23505') {
      throw new ConflictError(`A feed source with the code ${input.code} exists already.`, {
        type: '/problems/feed-source-exists',
      });
    }
    throw error;
  }
  ctx.logger.info({ city: cityCode, source: input.code }, 'feed source added');
  return input;
}
