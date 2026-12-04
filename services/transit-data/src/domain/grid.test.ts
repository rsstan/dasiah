import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cellArea, getResolution, latLngToCell } from 'h3-js';
import { describe, expect, it } from 'vitest';
import { estimatedCells, gridCells, type GeoJsonArea, type GeoJsonPolygon } from './grid.ts';

const ROOT = resolve(import.meta.dirname, '../../../..');
/** Warsaw is reference data; Vilnius is only a test fixture since cities are added by the admin. */
const FILES: Record<string, string> = {
  waw: 'db/seed/reference/boundaries/waw.geojson',
  vno: 'fixtures/boundaries/vno.geojson',
};
const boundary = (code: string): GeoJsonPolygon =>
  (JSON.parse(readFileSync(resolve(ROOT, FILES[code] ?? ''), 'utf8')) as { geometry: GeoJsonPolygon }).geometry;

describe('city grid', () => {
  // Cells at latitude 52-55 are smaller than the H3 average (about 0.097 km2 instead of 0.105).
  it('covers Warsaw with about 5 300 resolution-9 cells', () => {
    const cells = gridCells(boundary('waw'), 9);
    expect(cells.length).toBeGreaterThan(5_100);
    expect(cells.length).toBeLessThan(5_600);
    expect(new Set(cells.map((c) => c.h3)).size).toBe(cells.length);
    expect(cells.every((c) => getResolution(c.h3) === 9)).toBe(true);
    const km2 = cells.reduce((sum, c) => sum + cellArea(c.h3, 'km2'), 0);
    expect(km2).toBeGreaterThan(490); // city area 517 km2
    expect(km2).toBeLessThan(545);
    // Palace of Culture and Science is in the grid; Piaseczno (outside the city) is not.
    const ids = new Set(cells.map((c) => c.h3));
    expect(ids.has(latLngToCell(52.2318, 21.0059, 9))).toBe(true);
    expect(ids.has(latLngToCell(52.0841, 21.0242, 9))).toBe(false);
  });

  it('covers Vilnius and is deterministic', () => {
    const a = gridCells(boundary('vno'), 9);
    expect(a.length).toBeGreaterThan(4_100);
    expect(a.length).toBeLessThan(4_600);
    expect(gridCells(boundary('vno'), 9)).toEqual(a);
  });

  it('covers every part of a MultiPolygon once', () => {
    const waw = boundary('waw');
    const vno = boundary('vno');
    const both: GeoJsonArea = { type: 'MultiPolygon', coordinates: [waw.coordinates, vno.coordinates] };
    const cells = gridCells(both, 9);
    expect(cells.length).toBe(gridCells(waw, 9).length + gridCells(vno, 9).length);
    // The same part twice adds nothing.
    expect(gridCells({ type: 'MultiPolygon', coordinates: [waw.coordinates, waw.coordinates] }, 9)).toEqual(
      gridCells(waw, 9),
    );
  });

  it('estimates the size of a grid from the area, within 15 % (cells near 52-55° N are below the H3 average)', () => {
    for (const code of ['waw', 'vno']) {
      const actual = gridCells(boundary(code), 9).length;
      expect(Math.abs(estimatedCells(boundary(code), 9) - actual) / actual).toBeLessThan(0.15);
    }
    // A region is estimated without building millions of cells.
    const region: GeoJsonPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [20, 50],
          [26, 50],
          [26, 55],
          [20, 55],
          [20, 50],
        ],
      ],
    };
    expect(estimatedCells(region, 9)).toBeGreaterThan(1_000_000);
  });

  it('refuses anything but a polygon or a multipolygon', () => {
    expect(() => gridCells({ type: 'Point', coordinates: [] } as unknown as GeoJsonPolygon, 9)).toThrow(/Polygon/);
    expect(() => gridCells({ type: 'MultiPolygon', coordinates: [] }, 9)).toThrow(/MultiPolygon/);
  });
});
