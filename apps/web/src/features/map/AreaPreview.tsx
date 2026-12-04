// A small map that shows one area (the boundary of a city an admin is about to add), so the admin
// can see that it is the right place before the grid is built. Loaded on demand with MapLibre.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef } from 'react';
import type { BoundingBox } from '../../models/types.ts';
import { useTheme } from '../../shared/lib/theme.ts';
import { MAP_STYLE_URL } from './MapView.tsx';

maplibregl.setWorkerUrl(workerUrl);

export interface Area {
  readonly type: 'Polygon' | 'MultiPolygon';
  readonly coordinates: unknown[][];
}

interface Props {
  area: Area;
  bounds: BoundingBox;
  /** Accessible name of the map, e.g. "Boundary of Vilnius". */
  label: string;
}

export function AreaPreview({ area, bounds, label }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (container.current === null) {
      return;
    }
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL[theme],
      bounds: [bounds.west, bounds.south, bounds.east, bounds.north],
      fitBoundsOptions: { padding: 16 },
      attributionControl: { compact: true },
      dragRotate: false,
      maxPitch: 0,
    });
    map.on('load', () => {
      map.addSource('area', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: area } as never });
      map.addLayer({
        id: 'area-fill',
        type: 'fill',
        source: 'area',
        paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.15 },
      });
      map.addLayer({
        id: 'area-line',
        type: 'line',
        source: 'area',
        paint: { 'line-color': '#2563eb', 'line-width': 2 },
      });
    });
    return () => map.remove();
  }, [area, bounds, theme]);
  return <div ref={container} className="area-preview" role="img" aria-label={label} />;
}
