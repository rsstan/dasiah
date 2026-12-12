// MapLibre drops null feature properties, so popup values may be undefined.
// The map: basemap with OSM attribution, the result cells as one fill layer coloured by legend
// class, merged into larger hexagons when zoomed out, a popup per cell and a marker at the start.
// The gradient view draws the same results as a smooth image (gradient.ts) below the cells, which
// then turn transparent but stay clickable, so the popup works in both views.
// Clicking outside the cells (or "Start here" in a popup) picks a new start point.
import * as maplibregl from 'maplibre-gl';
import type {
  ExpressionSpecification,
  GeoJSONSource,
  ImageSource,
  LayerSpecification,
  MapMouseEvent,
  StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre finds its worker next to its own module, which is not where Vite serves the
// pre-bundled copy from; point it at the worker file explicitly (also emitted by the build).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { memo, useEffect, useRef, useState } from 'react';
import type { BoundingBox, CalculationResults, Coordinates, LegendClass } from '../../models/types.ts';
import { formatDuration, resolutionForZoom } from './display.ts';
import type { CellCollection, MapCell } from './hexagons.ts';
import type { Gradient } from './gradient.ts';
import { useGradient } from './useGradient.ts';
import { useHexagons } from './useHexagons.ts';
import type { MapViewMode } from './urlState.ts';
import { logger } from '../../shared/lib/logger.ts';
import { useTheme, type Theme } from '../../shared/lib/theme.ts';

maplibregl.setWorkerUrl(workerUrl);

/** Basemap per theme; both OpenFreeMap styles credit OpenStreetMap. */
export const MAP_STYLE_URL: Record<Theme, string> = {
  light:
    (import.meta.env['VITE_MAP_STYLE_URL'] as string | undefined) || 'https://tiles.openfreemap.org/styles/positron',
  dark:
    (import.meta.env['VITE_MAP_STYLE_URL_DARK'] as string | undefined) || 'https://tiles.openfreemap.org/styles/dark',
};

const SOURCE = 'cells';
const FILL = 'cells-fill';
const GRADIENT = 'gradient';
const GRADIENT_LAYER = 'gradient-raster';
const EMPTY: CellCollection = { type: 'FeatureCollection', features: [] };

const CELL_OPACITY: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 9, 0.72, 15, 0.5];
const CELL_OUTLINE = 'rgba(255, 255, 255, 0.25)';
const CELL_LAYER: LayerSpecification = {
  id: FILL,
  type: 'fill',
  source: SOURCE,
  paint: {
    'fill-color': ['get', 'color'],
    'fill-opacity': CELL_OPACITY,
    'fill-outline-color': CELL_OUTLINE,
  },
};

const GRADIENT_RASTER: LayerSpecification = {
  id: GRADIENT_LAYER,
  type: 'raster',
  source: GRADIENT,
  layout: { visibility: 'none' },
  paint: {
    'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 15, 0.6],
    'raster-resampling': 'linear',
    'raster-fade-duration': 0,
  },
};

/** The cell layer goes below the first label layer, so street and place names stay readable. */
function firstLabel(style: StyleSpecification): string | undefined {
  return style.layers.find((l) => l.type === 'symbol')?.id;
}

/**
 * A new basemap (theme change) keeps the cells and the gradient: their sources and layers move into
 * the new style (the view is applied again once the style is loaded).
 */
function keepCells(previous: StyleSpecification | undefined, next: StyleSpecification): StyleSpecification {
  const cells = previous?.sources[SOURCE];
  if (cells === undefined) {
    return next;
  }
  const image = previous?.sources[GRADIENT];
  const layers = [...next.layers];
  const at = layers.findIndex((l) => l.type === 'symbol');
  layers.splice(at < 0 ? layers.length : at, 0, ...(image === undefined ? [] : [GRADIENT_RASTER]), CELL_LAYER);
  const sources = { ...next.sources, [SOURCE]: cells, ...(image === undefined ? {} : { [GRADIENT]: image }) };
  return { ...next, sources, layers };
}

interface Props {
  bounds: BoundingBox;
  results: CalculationResults | undefined;
  legend: readonly LegendClass[];
  origin: Coordinates | undefined;
  onPick: (point: Coordinates) => void;
  /** Hexagons or the smooth gradient of the same results. */
  view?: MapViewMode;
}

// Memoised: the city layout re-renders on every change of the map state (status, departure),
// while the map needs to re-render only when its own props change.
export const MapView = memo(function MapView({ bounds, results, legend, origin, onPick, view = 'hexagons' }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | undefined>(undefined);
  const markerRef = useRef<maplibregl.Marker | undefined>(undefined);
  const pickRef = useRef(onPick);
  const legendRef = useRef(legend);
  const boundsRef = useRef(bounds);
  const [loaded, setLoaded] = useState(false);
  const [zoom, setZoom] = useState(11);
  /** The zoom at which the whole city fits with a margin; at or below it the overview is drawn. */
  const [overviewZoom, setOverviewZoom] = useState(11);
  const [mapError, setMapError] = useState<string | undefined>(undefined);
  /** Counts loaded styles: the view is applied again after a theme switch. */
  const [styleTick, setStyleTick] = useState(0);
  const { theme } = useTheme();
  const themeRef = useRef(theme);
  useEffect(() => {
    pickRef.current = onPick;
    legendRef.current = legend;
  }, [onPick, legend]);

  // Create the map once.
  useEffect(() => {
    if (container.current === null) {
      return;
    }
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL[themeRef.current],
      bounds: [bounds.west, bounds.south, bounds.east, bounds.north],
      // The style's sources credit OpenFreeMap, OpenMapTiles and OpenStreetMap (ODbL).
      // Compact (an ⓘ button) automatically when the map is narrow, e.g. on phones.
      attributionControl: {},
      maxPitch: 0,
      dragRotate: false,
    });
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('error', (e: { error?: unknown }) => {
      // Tile hiccups are frequent and harmless; only a failed style leaves the map blank.
      if (!map.isStyleLoaded()) {
        setMapError('The basemap could not be loaded. The results are still shown.');
      }
      logger.warn('map error', { error: e.error instanceof Error ? e.error.message : String(e.error) });
    });
    map.on('load', () => {
      map.addSource(SOURCE, { type: 'geojson', data: EMPTY });
      map.addLayer(CELL_LAYER, firstLabel(map.getStyle()));
      setZoom(map.getZoom());
      setOverviewZoom(fitZoom(map, boundsRef.current));
      setLoaded(true);
    });
    map.on('zoomend', () => setZoom(map.getZoom()));
    map.on('style.load', () => setStyleTick((t) => t + 1));
    map.on('resize', () => setOverviewZoom(fitZoom(map, boundsRef.current)));
    map.on('mouseenter', FILL, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', FILL, () => (map.getCanvas().style.cursor = ''));
    map.on('click', (e: MapMouseEvent) => {
      const feature = map.getLayer(FILL) ? map.queryRenderedFeatures(e.point, { layers: [FILL] })[0] : undefined;
      const point = { lat: e.lngLat.lat, lon: e.lngLat.lng };
      if (feature === undefined) {
        pickRef.current(point);
        return;
      }
      new maplibregl.Popup({ maxWidth: '260px' })
        .setLngLat(e.lngLat)
        .setDOMContent(
          popupContent(feature.properties as unknown as MapCell, legendRef.current, () => pickRef.current(point)),
        )
        .addTo(map);
    });
    return () => {
      map.remove();
      mapRef.current = undefined;
    };
    // The bounds of the first city only; later changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme switch: the basemap of the theme, with the cells carried over.
  useEffect(() => {
    const map = mapRef.current;
    if (map === undefined || themeRef.current === theme) {
      return;
    }
    themeRef.current = theme;
    map.setStyle(MAP_STYLE_URL[theme], { transformStyle: keepCells });
  }, [theme]);

  // City switch: fly to the new city.
  useEffect(() => {
    boundsRef.current = bounds;
    const map = mapRef.current;
    if (map === undefined) {
      return;
    }
    map.fitBounds([bounds.west, bounds.south, bounds.east, bounds.north], { padding: FIT_PADDING, duration: 600 });
    setOverviewZoom(fitZoom(map, bounds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds.west, bounds.south, bounds.east, bounds.north]);

  const resolution = results === undefined ? undefined : resolutionForZoom(zoom, overviewZoom, results.resolution);
  // Prepared off the main thread; while a new resolution is prepared the previous cells stay.
  const prepared = useHexagons(results, resolution, legend);
  const data = results === undefined ? EMPTY : prepared;

  /** The cell data the map has finished drawing (exposed as data-cells and data-resolution for tests). */
  const [drawn, setDrawn] = useState<CellCollection | undefined>(undefined);
  useEffect(() => {
    const map = mapRef.current;
    if (loaded && map !== undefined && data !== undefined) {
      (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data);
      map.once('idle', () => setDrawn(data));
    }
  }, [loaded, data]);
  const cellsState =
    data === undefined ? 'preparing' : data.features.length === 0 ? 'empty' : drawn === data ? 'ready' : 'drawing';

  // Gradient view: the image is prepared (off the main thread) only while the view is on.
  const gradientOn = view === 'gradient' && results !== undefined;
  const image = useGradient(gradientOn ? results : undefined, bounds, legend);
  /** The image the map shows (exposed as data-gradient for tests). */
  const [shown, setShown] = useState<Gradient | undefined>(undefined);
  const imageUrl = useRef<string | undefined>(undefined);
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || map === undefined || image === undefined || !map.getLayer(FILL)) {
      return;
    }
    let cancelled = false;
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.pixels), image.width), 0, 0);
    canvas.toBlob((blob) => {
      if (cancelled || blob === null) {
        return;
      }
      const url = URL.createObjectURL(blob);
      const source = map.getSource(GRADIENT) as ImageSource | undefined;
      if (source === undefined) {
        map.addSource(GRADIENT, { type: 'image', url, coordinates: image.coordinates });
        map.addLayer(GRADIENT_RASTER, FILL);
      } else {
        void source.updateImage({ url, coordinates: image.coordinates });
      }
      if (imageUrl.current !== undefined) {
        URL.revokeObjectURL(imageUrl.current);
      }
      imageUrl.current = url;
      setShown(image);
    }, 'image/png');
    return () => {
      cancelled = true;
    };
  }, [loaded, image, styleTick]);
  useEffect(
    () => () => {
      if (imageUrl.current !== undefined) {
        URL.revokeObjectURL(imageUrl.current);
      }
    },
    [],
  );
  const gradientVisible = gradientOn && image !== undefined && shown === image;
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || map === undefined || !map.getLayer(FILL)) {
      return;
    }
    // Transparent cells still answer clicks, so the popup works over the gradient.
    map.setPaintProperty(FILL, 'fill-opacity', view === 'gradient' ? 0 : CELL_OPACITY);
    map.setPaintProperty(FILL, 'fill-outline-color', view === 'gradient' ? 'rgba(0, 0, 0, 0)' : CELL_OUTLINE);
    if (map.getLayer(GRADIENT_LAYER)) {
      map.setLayoutProperty(GRADIENT_LAYER, 'visibility', gradientVisible ? 'visible' : 'none');
    }
  }, [loaded, view, gradientVisible, styleTick]);
  const gradientState =
    view !== 'gradient' ? undefined : !gradientOn ? 'empty' : gradientVisible ? 'ready' : 'preparing';

  useEffect(() => {
    const map = mapRef.current;
    markerRef.current?.remove();
    markerRef.current = undefined;
    if (map !== undefined && origin !== undefined) {
      markerRef.current = new maplibregl.Marker({ color: '#1f2937' }).setLngLat([origin.lon, origin.lat]).addTo(map);
    }
  }, [origin, loaded]);

  return (
    <div className="map-wrap">
      <div
        ref={container}
        className="map"
        role="region"
        aria-label="Map"
        data-cells={cellsState}
        data-resolution={resolution}
        data-view={view}
        data-gradient={gradientState}
      />
      {mapError !== undefined && <p className="map-error">{mapError}</p>}
    </div>
  );
});

/** Margin around the city, in pixels, when the map shows it whole. */
const FIT_PADDING = 20;

/** The zoom at which the city's bounding box fits the map with FIT_PADDING. */
function fitZoom(map: maplibregl.Map, bounds: BoundingBox): number {
  const camera = map.cameraForBounds([bounds.west, bounds.south, bounds.east, bounds.north], { padding: FIT_PADDING });
  return camera?.zoom ?? map.getZoom();
}

function popupContent(cell: MapCell, legend: readonly LegendClass[], onStartHere: () => void): HTMLElement {
  const root = document.createElement('div');
  root.className = 'cell-popup';
  const cls = legend.find((c) => c.code === cell.class);
  const title = document.createElement('strong');
  title.textContent = cls?.label ?? cell.class;
  root.append(title);
  const rows: [string, string][] = [
    ['Public transport', formatDuration(cell.transitS)],
    ['Car', formatDuration(cell.carS)],
    ['Ratio', typeof cell.ratio === 'number' ? `× ${cell.ratio.toFixed(2)}` : '—'],
  ];
  const table = document.createElement('dl');
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    table.append(dt, dd);
  }
  root.append(table);
  if (cell.count > 1) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = `Median of ${cell.count} cells. Zoom in for detail.`;
    root.append(note);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Start here';
  button.addEventListener('click', onStartHere);
  root.append(button);
  return root;
}
