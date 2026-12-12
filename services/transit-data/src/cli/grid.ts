// Builds the H3 grid of a city from its boundary and stores it (as svc_transit).
//
//   pnpm transit:grid --city waw [--boundary db/seed/reference/boundaries/waw.geojson]
//   (without a file: db/seed/reference/boundaries/<city>.geojson, else the boundary stored in the database)
//
// Replaces cities.bounds with the boundary polygon, adds and removes cells, then recomputes the
// access stops of every validated or active feed version of the city. The coverage view is
// refreshed with the next activation.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertServiceRole, createDatabase, createLogger, createPool, transaction } from '@heatmap/common';
import { loadServiceConfig } from '../config.ts';
import { gridCells, type GeoJsonArea } from '../domain/grid.ts';
import {
  findBoundary,
  findCity,
  loadedFeedVersions,
  rebuildHexStopAccess,
  replaceGrid,
} from '../repositories/cities.ts';

const ROOT = resolve(import.meta.dirname, '../../../..');

export async function gridCommand(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { values } = parseArgs({ args, options: { city: { type: 'string' }, boundary: { type: 'string' } } });
  const code = values.city;
  if (code === undefined) {
    throw new Error('usage: pnpm transit:grid --city <code> [--boundary <file.geojson>]');
  }
  const config = loadServiceConfig(env);
  const logger = createLogger({ service: 'transit-grid', level: config.LOG_LEVEL });
  // The boundary: the given file, else the reference file of the city, else the stored one (cities
  // added by the admin have no file).
  const file = values.boundary ?? resolve(ROOT, 'db/seed/reference/boundaries', `${code}.geojson`);
  const fromFile = values.boundary !== undefined || existsSync(file);
  const read = (json: string): GeoJsonArea => {
    const parsed = JSON.parse(json) as { geometry?: GeoJsonArea } & GeoJsonArea;
    return parsed.geometry ?? parsed;
  };

  const pool = createPool({
    connectionString: config.DATABASE_URL,
    applicationName: 'transit-grid',
    statementTimeoutMs: config.IMPORT_STATEMENT_TIMEOUT_MS,
  });
  try {
    await assertServiceRole(pool);
    const db = createDatabase(pool);
    const city = await findCity(db, code);
    if (city === undefined) {
      throw new Error(`unknown city ${code}`);
    }
    const stored = fromFile ? undefined : await findBoundary(db, code);
    if (!fromFile && stored === undefined) {
      throw new Error(`no boundary for ${code}: no file ${file} and none stored`);
    }
    const boundary = read(fromFile ? readFileSync(file, 'utf8') : (stored ?? ''));
    const cells = gridCells(boundary, city.h3Resolution);
    const counts = await transaction(db, async (trx) => {
      const changed = await replaceGrid(trx, city.cityId, JSON.stringify(boundary), cells);
      const feeds = await loadedFeedVersions(trx, city.cityId);
      for (const fv of feeds) {
        await rebuildHexStopAccess(trx, fv);
      }
      return { ...changed, feedsRebuilt: feeds };
    });
    logger.info({ city: code, resolution: city.h3Resolution, ...counts }, 'grid stored');
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    await gridCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
