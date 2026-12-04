// Column types that Drizzle does not ship, for the PostgreSQL types the migrations use.
import { sql } from 'drizzle-orm';
import { customType } from 'drizzle-orm/pg-core';

/** Case-insensitive text (extension citext). */
export const citext = customType<{ data: string }>({ dataType: () => 'citext' });

/** IP address; written and read as text. */
export const inet = customType<{ data: string }>({ dataType: () => 'inet' });

/** Binary data, e.g. a SHA-256. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export interface LatLonPoint {
  readonly lat: number;
  readonly lon: number;
}

/** Reads a PostGIS point as PostgreSQL returns it: hex EWKB, little or big endian, with or without SRID. */
export function pointFromEwkb(hex: string): LatLonPoint {
  const buf = Buffer.from(hex, 'hex');
  const little = buf.readUInt8(0) === 1;
  const type = little ? buf.readUInt32LE(1) : buf.readUInt32BE(1);
  const offset = 5 + ((type & 0x20000000) !== 0 ? 4 : 0);
  const double = (at: number) => (little ? buf.readDoubleLE(at) : buf.readDoubleBE(at));
  if ((type & 0xff) !== 1 || buf.length < offset + 16) {
    throw new Error('not a PostGIS point');
  }
  return { lon: double(offset), lat: double(offset + 8) };
}

/** geography(Point, 4326) as {lat, lon}. */
export const geographyPoint = customType<{ data: LatLonPoint; driverData: string }>({
  dataType: () => 'geography(Point, 4326)',
  toDriver: (p) => sql`ST_SetSRID(ST_MakePoint(${p.lon}, ${p.lat}), 4326)::geography`,
  fromDriver: (hex) => pointFromEwkb(hex),
});
