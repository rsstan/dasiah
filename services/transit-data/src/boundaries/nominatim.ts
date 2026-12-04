// Administrative boundaries of cities from OpenStreetMap through Nominatim (search with
// polygon_geojson), for the admin's "add a city" form. The usage policy of the public instance:
// an identifying User-Agent and at most one request per second; an admin searches rarely.
import { HttpClient, type Logger } from '@heatmap/common';
import type { TransitDataApi } from '@heatmap/contracts';
import { polygonsOf, type GeoJsonArea } from '../domain/grid.ts';

export type BoundaryCandidate = TransitDataApi.components['schemas']['BoundaryCandidate'];

interface NominatimPlace {
  osm_type?: string;
  osm_id?: number;
  name?: string;
  display_name?: string;
  lat?: string;
  lon?: string;
  /** [south, north, west, east] as strings. */
  boundingbox?: [string, string, string, string];
  address?: { country_code?: string };
  geojson?: { type?: string; coordinates?: unknown };
}

const isArea = (g: NominatimPlace['geojson']): g is GeoJsonArea => {
  if (g === undefined || (g.type !== 'Polygon' && g.type !== 'MultiPolygon') || !Array.isArray(g.coordinates)) {
    return false;
  }
  try {
    polygonsOf(g as GeoJsonArea);
    return true;
  } catch {
    return false;
  }
};

/** A Nominatim result as a candidate; undefined for places without a usable polygon. */
export function toCandidate(place: NominatimPlace): BoundaryCandidate | undefined {
  const box = place.boundingbox?.map(Number);
  const [south, north, west, east] = box ?? [];
  if (
    !isArea(place.geojson) ||
    place.osm_type === undefined ||
    place.osm_id === undefined ||
    south === undefined ||
    north === undefined ||
    west === undefined ||
    east === undefined
  ) {
    return undefined;
  }
  const code = place.address?.country_code?.toUpperCase();
  return {
    osmId: `${place.osm_type}/${place.osm_id}`,
    name: place.name !== undefined && place.name !== '' ? place.name : ((place.display_name ?? '').split(',')[0] ?? ''),
    displayName: place.display_name ?? '',
    countryCode: code !== undefined && /^[A-Z]{2}$/.test(code) ? code : null,
    center: { lat: Number(place.lat), lon: Number(place.lon) },
    bounds: { west, south, east, north },
    boundary: place.geojson as BoundaryCandidate['boundary'],
  };
}

export class BoundarySearch {
  private readonly http: HttpClient;

  constructor(baseUrl: string, logger: Logger, timeoutMs: number) {
    this.http = new HttpClient({
      name: 'boundaries',
      baseUrl,
      logger,
      timeoutMs,
      retries: 1,
      headers: { 'user-agent': 'transit-heatmap/1.0' },
    });
  }

  /** Settlements matching the name that have an administrative polygon, best first, at most 5. */
  async search(query: string): Promise<BoundaryCandidate[]> {
    const places = await this.http.getJson<NominatimPlace[]>('/search', {
      query: {
        q: query,
        format: 'jsonv2',
        featureType: 'settlement',
        polygon_geojson: 1,
        // Simplified to about 50 m: enough for a grid of 170 m cells, far smaller to store and draw.
        polygon_threshold: 0.0005,
        addressdetails: 1,
        limit: 10,
      },
    });
    return places.flatMap((p) => toCandidate(p) ?? []).slice(0, 5);
  }
}
