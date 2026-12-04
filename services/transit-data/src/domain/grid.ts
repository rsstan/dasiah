// The H3 grid of a city: every cell at the city's resolution whose centre lies inside the city
// boundary (h3-js polygonToCells), with the cell centre as centroid. The boundary is a GeoJSON
// Polygon or MultiPolygon (an administrative area from OpenStreetMap may have several parts).
import { cellToLatLng, getHexagonAreaAvg, polygonToCells } from 'h3-js';

type Ring = readonly (readonly [number, number])[];

export interface GeoJsonPolygon {
  readonly type: 'Polygon';
  /** Rings of [lon, lat] positions; the first is the outer ring. */
  readonly coordinates: readonly Ring[];
}

export interface GeoJsonMultiPolygon {
  readonly type: 'MultiPolygon';
  readonly coordinates: readonly (readonly Ring[])[];
}

export type GeoJsonArea = GeoJsonPolygon | GeoJsonMultiPolygon;

export interface GridCell {
  readonly h3: string;
  readonly lat: number;
  readonly lon: number;
}

/** Polygons of an area, each as rings of [lon, lat]; throws on anything else. */
export function polygonsOf(area: GeoJsonArea): (readonly Ring[])[] {
  if (area.type === 'Polygon' && area.coordinates.length > 0) {
    return [area.coordinates];
  }
  if (area.type === 'MultiPolygon' && area.coordinates.length > 0 && area.coordinates.every((p) => p.length > 0)) {
    return [...area.coordinates];
  }
  throw new Error('the boundary must be a GeoJSON Polygon or MultiPolygon');
}

export function gridCells(boundary: GeoJsonArea, resolution: number): GridCell[] {
  const ids = new Set<string>();
  for (const polygon of polygonsOf(boundary)) {
    const rings = polygon.map((ring) => ring.map(([lon, lat]) => [lon, lat]));
    for (const h3 of polygonToCells(rings, resolution, true)) {
      ids.add(h3);
    }
  }
  return [...ids].sort().map((h3) => {
    const [lat, lon] = cellToLatLng(h3);
    return { h3, lat, lon };
  });
}

/** Area of a ring in km2 (equirectangular projection around the ring; plenty for a city). */
function ringKm2(ring: Ring): number {
  const lat0 = (ring.reduce((sum, [, lat]) => sum + lat, 0) / Math.max(ring.length, 1)) * (Math.PI / 180);
  const x = (lon: number) => lon * 111.32 * Math.cos(lat0);
  const y = (lat: number) => lat * 110.57;
  let twice = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [lon1, lat1] = ring[i] ?? [0, 0];
    const [lon2, lat2] = ring[i + 1] ?? [0, 0];
    twice += x(lon1) * y(lat2) - x(lon2) * y(lat1);
  }
  return Math.abs(twice) / 2;
}

/**
 * About how many cells `gridCells` would return, without building them: a region-size boundary
 * is refused before its millions of cells are computed.
 */
export function estimatedCells(boundary: GeoJsonArea, resolution: number): number {
  const km2 = polygonsOf(boundary).reduce(
    (sum, [outer, ...holes]) => sum + ringKm2(outer ?? []) - holes.reduce((h, ring) => h + ringKm2(ring), 0),
    0,
  );
  return Math.round(km2 / getHexagonAreaAvg(resolution, 'km2'));
}
