// Display helpers of the map that need no H3 code, so the map component can use them without
// loading h3-js on the main thread (the polygons are built in hexagons.worker.ts).

import type { CalculationResults, LegendClass, LegendClassCode } from '../../models/types.ts';

/** Legend class of a ratio: minRatio inclusive, maxRatio exclusive (null = unbounded). */
export function classify(ratio: number, legend: readonly LegendClass[]): LegendClassCode {
  const hit = legend.find(
    (c) => c.minRatio !== null && ratio >= c.minRatio && (c.maxRatio === null || ratio < c.maxRatio),
  );
  return hit?.code ?? 'very_poor';
}

/**
 * Results with every cell that has a ratio classified by the current legend. The browser keeps
 * results for a day (immutable), so after a change of the thresholds it could hold the classes of
 * the old legend; the special classes (no ratio) are kept as the server sent them.
 */
export function withLegend(results: CalculationResults, legend: readonly LegendClass[]): CalculationResults {
  if (legend.length === 0) {
    return results;
  }
  return {
    ...results,
    cells: results.cells.map((c) => (c.ratio === null ? c : { ...c, class: classify(c.ratio, legend) })),
  };
}

/** How far above the zoom that fits the whole city the overview still counts as the overview. */
export const OVERVIEW_TOLERANCE = 0.25;

/**
 * H3 resolution drawn at a zoom level: resolution 9 (one cell merges 7 computed ones) only in the
 * overview, when the map is zoomed out so far that the whole city fits on the screen with a margin
 * (`overviewZoom`, the zoom `fitBounds` gives); any zoom further in shows the computed cells.
 * Never finer than the data.
 */
export function resolutionForZoom(zoom: number, overviewZoom: number, dataResolution: number): number {
  const wanted = zoom <= overviewZoom + OVERVIEW_TOLERANCE ? 9 : 10;
  return Math.min(wanted, dataResolution);
}

/** "1 h 05 min", "23 min", "—". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) {
    return '—';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}
