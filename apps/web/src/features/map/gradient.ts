// The gradient view (docs/05-algorithms.md#10): the same result cells as a smooth heatmap. The
// ratio of every cell is written at the pixel of its centre on a grid over the city, the grid is
// smoothed by normalised convolution (smoothed sum of values / smoothed count, so cells without a
// value do not pull the colour) and coloured with a continuous scale through the legend colours.
// Ratios are smoothed as logarithms: 0.8 and 1.25 are equally far from 1. Pixels are spaced
// evenly in Web Mercator, the projection in which the map stretches the image between its corners.
// Runs in the hexagon worker; nothing here touches the DOM.
import { cellToLatLng, getHexagonAreaAvg, getResolution, UNITS } from 'h3-js';
import type { BoundingBox, CellResult, LegendClass } from '../../models/types.ts';

/** A job for the worker; `id` matches the answer to the request. */
export interface GradientRequest {
  id: number;
  cells: readonly CellResult[];
  bounds: BoundingBox;
  legend: readonly LegendClass[];
  /** Pixels on the longer side of the image. */
  size?: number;
  /** Standard deviation of the smoothing, metres. */
  sigmaM?: number;
}

/** An RGBA image and its corners [lon, lat]: top left, top right, bottom right, bottom left. */
export interface Gradient {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
}

export const GRADIENT_SIZE = 1024;
export const GRADIENT_SIGMA_M = 150;
/** Colour of areas whose cells have no ratio (unreachable, no stop nearby). */
const MISSING_RGB: [number, number, number] = [150, 150, 150];

const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/**
 * Colour stops of the continuous scale: each ranged class of the legend contributes its colour at
 * the middle of its range (an open range at 1.15 times its lower bound), so a value in the middle of
 * a class has exactly the class colour and the colour changes smoothly across a boundary.
 */
export function colourStops(legend: readonly LegendClass[]): { at: number; rgb: [number, number, number] }[] {
  return legend
    .filter((c) => c.minRatio !== null)
    .sort((a, b) => (a.minRatio ?? 0) - (b.minRatio ?? 0))
    .map((c) => {
      const min = c.minRatio ?? 0;
      const at = c.maxRatio === null ? min * 1.15 : min === 0 ? c.maxRatio * 0.85 : (min + c.maxRatio) / 2;
      return { at, rgb: hexToRgb(c.color) };
    });
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The colour of a ratio on the scale (clamped to the first and the last stop). */
export function colourAt(stops: ReturnType<typeof colourStops>, ratio: number): [number, number, number] {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (first === undefined || last === undefined) {
    return MISSING_RGB;
  }
  if (ratio <= first.at) {
    return first.rgb;
  }
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1] as (typeof stops)[number];
    const b = stops[i] as (typeof stops)[number];
    if (ratio <= b.at) {
      const t = (ratio - a.at) / (b.at - a.at);
      return mix(a.rgb, b.rgb, t);
    }
  }
  return last.rgb;
}

/** Three box blurs in place (rows, then columns): close to a Gaussian, linear in the image size. */
function blur(grid: Float32Array, width: number, height: number, radius: number): void {
  if (radius < 1) {
    return;
  }
  const line = new Float32Array(Math.max(width, height));
  const pass = (count: number, length: number, at: (i: number, j: number) => number) => {
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < length; j++) {
        line[j] = grid[at(i, j)] ?? 0;
      }
      let sum = 0;
      for (let j = -radius; j <= radius; j++) {
        sum += j >= 0 && j < length ? (line[j] ?? 0) : 0;
      }
      for (let j = 0; j < length; j++) {
        grid[at(i, j)] = sum / (2 * radius + 1);
        const out = j - radius;
        const into = j + radius + 1;
        sum += (into < length ? (line[into] ?? 0) : 0) - (out >= 0 ? (line[out] ?? 0) : 0);
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(height, width, (row, col) => row * width + col);
    pass(width, height, (col, row) => row * width + col);
  }
}

/** The heatmap image of result cells over the city's bounds. */
export function gradient({
  cells,
  bounds,
  legend,
  size = GRADIENT_SIZE,
  sigmaM = GRADIENT_SIGMA_M,
}: Omit<GradientRequest, 'id'>): Gradient {
  const midLat = (bounds.north + bounds.south) / 2;
  const widthM = (bounds.east - bounds.west) * 111_320 * Math.cos((midLat * Math.PI) / 180);
  const heightM = (bounds.north - bounds.south) * 110_540;
  const metresPerPixel = Math.max(widthM, heightM) / size;
  const width = Math.max(1, Math.round(widthM / metresPerPixel));
  const height = Math.max(1, Math.round(heightM / metresPerPixel));
  const yNorth = mercatorY(bounds.north);
  const ySouth = mercatorY(bounds.south);

  const sum = new Float32Array(width * height); // sum of log(ratio)
  const count = new Float32Array(width * height); // cells with a ratio
  const missing = new Float32Array(width * height); // cells without one
  for (const cell of cells) {
    const [lat, lon] = cellToLatLng(cell.h3);
    const col = Math.floor(((lon - bounds.west) / (bounds.east - bounds.west)) * width);
    const row = Math.floor(((yNorth - mercatorY(lat)) / (yNorth - ySouth)) * height);
    if (col < 0 || col >= width || row < 0 || row >= height) {
      continue;
    }
    const i = row * width + col;
    if (cell.ratio === null || cell.ratio <= 0) {
      missing[i] = (missing[i] ?? 0) + 1;
    } else {
      sum[i] = (sum[i] ?? 0) + Math.log(cell.ratio);
      count[i] = (count[i] ?? 0) + 1;
    }
  }

  // Three box blurs of width w approximate a Gaussian of variance 3 (w^2 - 1) / 12.
  const sigmaPx = sigmaM / metresPerPixel;
  const radius = Math.max(0, Math.round((Math.sqrt(4 * sigmaPx * sigmaPx + 1) - 1) / 2));
  blur(sum, width, height, radius);
  blur(count, width, height, radius);
  blur(missing, width, height, radius);

  // Cells per pixel where the grid covers everything: the reference for fading out at the edges.
  const first = cells[0];
  const full =
    first === undefined ? 1 : (metresPerPixel * metresPerPixel) / getHexagonAreaAvg(getResolution(first.h3), UNITS.m2);
  const stops = colourStops(legend);
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const valued = count[i] ?? 0;
    const total = valued + (missing[i] ?? 0);
    const coverage = Math.min(1, Math.max(0, (total / full - 0.25) / 0.5));
    if (coverage === 0) {
      continue; // outside the cells: transparent
    }
    const share = valued / total;
    const colour = valued > 0 ? colourAt(stops, Math.exp((sum[i] ?? 0) / valued)) : MISSING_RGB;
    const [r, g, b] = mix(MISSING_RGB, colour, share);
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    // Areas without a ratio stay lighter, so the map below shows through.
    pixels[i * 4 + 3] = 255 * coverage * (0.45 + 0.55 * share);
  }
  return {
    width,
    height,
    pixels,
    coordinates: [
      [bounds.west, bounds.north],
      [bounds.east, bounds.north],
      [bounds.east, bounds.south],
      [bounds.west, bounds.south],
    ],
  };
}

type Rgb = readonly [number, number, number];

function mix(a: Rgb, b: Rgb, t: number): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}
