import { cellToLatLng, gridDisk, latLngToCell } from 'h3-js';
import { describe, expect, it } from 'vitest';
import type { BoundingBox, CellResult } from '../../models/types.ts';
import { LEGEND } from '../../shared/test-support.ts';
import { classify } from './display.ts';
import { colourAt, colourStops, gradient } from './gradient.ts';

const centre = { lat: 52.23, lon: 21.01 };
const bounds: BoundingBox = { west: 20.98, south: 52.21, east: 21.04, north: 52.25 };

const cell = (h3: string, ratio: number | null): CellResult => ({
  h3,
  transitS: ratio === null ? null : Math.round(ratio * 600),
  carS: ratio === null ? null : 600,
  ratio,
  class: ratio === null ? 'unreachable' : classify(ratio, LEGEND),
});

/** A patch of resolution-10 cells around the centre, each with the ratio `at` gives its centre. */
const patch = (at: (lat: number, lon: number) => number | null, rings = 14): CellResult[] =>
  gridDisk(latLngToCell(centre.lat, centre.lon, 10), rings).map((h3) => {
    const [lat, lon] = cellToLatLng(h3);
    return cell(h3, at(lat, lon));
  });

const hex = (rgb: readonly number[]) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** The RGBA pixel of the image at a point. */
function pixelAt(image: ReturnType<typeof gradient>, lat: number, lon: number): number[] {
  const y = (l: number) => Math.log(Math.tan(Math.PI / 4 + (l * Math.PI) / 360));
  const col = Math.floor(((lon - bounds.west) / (bounds.east - bounds.west)) * image.width);
  const row = Math.floor(((y(bounds.north) - y(lat)) / (y(bounds.north) - y(bounds.south))) * image.height);
  const i = (row * image.width + col) * 4;
  return [...image.pixels.slice(i, i + 4)];
}

describe('gradient colour scale', () => {
  it('has the class colour in the middle of each class and blends across the boundaries', () => {
    const stops = colourStops(LEGEND);
    expect(stops.map((s) => s.at)).toEqual([0.85, 1.15, 1.5, 2.1, 2.875]);
    expect(hex(colourAt(stops, 1.5))).toBe('#fee08b');
    expect(hex(colourAt(stops, 0.2))).toBe('#1a9850'); // clamped below the first stop
    expect(hex(colourAt(stops, 9))).toBe('#d73027'); // and above the last
    const boundary = colourAt(stops, 1.3);
    expect(boundary).not.toEqual(colourAt(stops, 1.15));
    expect(boundary).not.toEqual(colourAt(stops, 1.5));
  });
});

describe('gradient image', () => {
  it('spans the bounds with corners in MapLibre order and keeps the aspect of the area', () => {
    const image = gradient({ cells: patch(() => 1.5), bounds, legend: LEGEND, size: 256 });
    expect(image.coordinates).toEqual([
      [bounds.west, bounds.north],
      [bounds.east, bounds.north],
      [bounds.east, bounds.south],
      [bounds.west, bounds.south],
    ]);
    // 4.1 km wide and 4.4 km high at this latitude: the height is the longer side.
    expect(image.height).toBe(256);
    expect(image.width).toBeLessThan(256);
    expect(image.pixels.length).toBe(image.width * image.height * 4);
  });

  it('colours a uniform area with its class colour and leaves the outside transparent', () => {
    const image = gradient({ cells: patch(() => 1.5), bounds, legend: LEGEND, size: 256 });
    const inside = pixelAt(image, centre.lat, centre.lon);
    expect(hex(inside.slice(0, 3))).toBe('#fee08b');
    expect(inside[3]).toBe(255);
    expect(pixelAt(image, 52.248, 20.985)[3]).toBe(0);
  });

  it('changes smoothly from a fast to a slow half instead of stepping at the border', () => {
    const image = gradient({
      cells: patch((_lat, lon) => (lon < centre.lon ? 0.8 : 3)),
      bounds,
      legend: LEGEND,
      size: 256,
    });
    const stops = colourStops(LEGEND);
    // The ratio on the scale whose colour is closest to the pixel.
    const ratioOf = (rgb: number[]) => {
      let best = { ratio: 0, distance: Infinity };
      for (let r = 0.5; r <= 4; r *= 1.01) {
        const c = colourAt(stops, r);
        const distance = c.reduce((d, v, k) => d + (v - (rgb[k] ?? 0)) ** 2, 0);
        if (distance < best.distance) {
          best = { ratio: r, distance };
        }
      }
      return best.ratio;
    };
    const ratios = [-0.006, -0.002, 0, 0.002, 0.006].map((d) => ratioOf(pixelAt(image, centre.lat, centre.lon + d)));
    for (let i = 1; i < ratios.length; i++) {
      expect(ratios[i]).toBeGreaterThanOrEqual(ratios[i - 1] ?? 0);
    }
    expect(hex(pixelAt(image, centre.lat, centre.lon - 0.006).slice(0, 3))).toBe('#1a9850');
    expect(hex(pixelAt(image, centre.lat, centre.lon + 0.006).slice(0, 3))).toBe('#d73027');
    // The border itself is a blend between the two halves.
    expect(ratios[2]).toBeGreaterThan(1.1);
    expect(ratios[2]).toBeLessThan(2.5);
  });

  it('draws cells without a ratio in a lighter grey and does not let them change nearby colours', () => {
    const image = gradient({
      cells: patch((_lat, lon) => (lon < centre.lon ? null : 1.5)),
      bounds,
      legend: LEGEND,
      size: 256,
    });
    const empty = pixelAt(image, centre.lat, centre.lon - 0.006);
    expect(empty.slice(0, 3)).toEqual([150, 150, 150]);
    expect(empty[3]).toBeLessThan(255);
    const near = pixelAt(image, centre.lat, centre.lon + 0.0015);
    // Mixed with grey by the share of empty cells, but the hue is still the class colour, not a ratio
    // pulled towards anything.
    expect(near[3]).toBeLessThan(255);
    expect((near[0] ?? 0) - (near[2] ?? 0)).toBeGreaterThan(0);
  });
});
