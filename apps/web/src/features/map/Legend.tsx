import { memo } from 'react';
import type { LegendClass } from '../../models/types.ts';
import { Button } from '../../shared/ui/index.ts';
import type { MapViewMode } from './urlState.ts';

interface Props {
  classes: readonly LegendClass[];
  view?: MapViewMode;
  onViewChange?: (view: MapViewMode) => void;
}

// Memoised: the legend comes from the query cache and does not change while the map state does.
export const Legend = memo(function Legend({ classes, view = 'hexagons', onViewChange }: Props) {
  const sorted = [...classes].sort((a, b) => a.sortOrder - b.sortOrder);
  const ranged = sorted.filter((c) => c.minRatio !== null);
  const special = sorted.filter((c) => c.minRatio === null);
  return (
    <section className="legend" aria-label="Legend">
      <div className="legend-head">
        <h2>Transit time ÷ car time</h2>
        {onViewChange !== undefined && (
          <div className="view-switch" role="group" aria-label="Map view">
            {(['hexagons', 'gradient'] as const).map((v) => (
              <Button
                key={v}
                size="sm"
                variant={view === v ? 'primary' : 'secondary'}
                aria-pressed={view === v}
                onClick={() => onViewChange(v)}
              >
                {v === 'hexagons' ? 'Hexagons' : 'Gradient'}
              </Button>
            ))}
          </div>
        )}
      </div>
      {view === 'gradient' ? (
        <>
          <GradientScale classes={ranged} />
          <ul>{special.map(item)}</ul>
        </>
      ) : (
        <ul>{sorted.map(item)}</ul>
      )}
    </section>
  );
});

function item(c: LegendClass) {
  return (
    <li key={c.code}>
      <span className="swatch" style={{ background: c.color }} aria-hidden="true" />
      <span className="range">{range(c)}</span>
      <span className="label">{c.label}</span>
    </li>
  );
}

/**
 * The continuous scale of the gradient view: each class takes an equal part of the bar with its
 * colour in the middle (as in gradient.ts), the class boundaries are marked under the bar.
 */
function GradientScale({ classes }: { classes: readonly LegendClass[] }) {
  const part = 100 / Math.max(1, classes.length);
  const stops = classes.map((c, i) => `${c.color} ${(i + 0.5) * part}%`).join(', ');
  const first = classes[0];
  const last = classes[classes.length - 1];
  return (
    <figure className="gradient-scale">
      <div
        className="gradient-bar"
        // Colours from the API (legend), like the swatches: the one kind of inline style used.
        style={{ background: `linear-gradient(to right, ${stops})` }}
        role="img"
        aria-label={`From ${first?.label ?? ''} to ${last?.label ?? ''}, changing smoothly`}
      />
      <div className="gradient-ticks" aria-hidden="true">
        {classes.slice(1).map((c, i) => (
          <span key={c.code} style={{ left: `${(i + 1) * part}%` }}>
            {c.minRatio?.toFixed(1)}
          </span>
        ))}
      </div>
      <figcaption>
        <span>{first?.label}</span>
        <span>{last?.label}</span>
      </figcaption>
    </figure>
  );
}

function range(c: LegendClass): string {
  if (c.minRatio === null) {
    return '';
  }
  return c.maxRatio === null ? `≥ ${c.minRatio.toFixed(1)}` : `${c.minRatio.toFixed(1)}–${c.maxRatio.toFixed(1)}`;
}
