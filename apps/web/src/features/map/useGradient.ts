// The heatmap image of the gradient view, prepared in a Web Worker (gradient.worker.ts) only while
// the view is on. One image per results, bounds and legend; an answer for older inputs is dropped.
// Where Worker is missing (tests in jsdom) or fails, the work runs on the main thread.
import { useEffect, useRef, useState } from 'react';
import type { BoundingBox, CalculationResults, LegendClass } from '../../models/types.ts';
import { logger } from '../../shared/lib/logger.ts';
import type { Gradient, GradientRequest } from './gradient.ts';

interface Answer {
  id: number;
  data: Gradient;
}

interface Inputs {
  results: CalculationResults;
  bounds: BoundingBox;
  legend: readonly LegendClass[];
}

/** The image for `results`; undefined while it is prepared or when `results` is undefined. */
export function useGradient(
  results: CalculationResults | undefined,
  bounds: BoundingBox,
  legend: readonly LegendClass[],
): Gradient | undefined {
  const worker = useRef<Worker | undefined>(undefined);
  const broken = useRef(false);
  const nextId = useRef(0);
  const [prepared, setPrepared] = useState<{ inputs: Inputs; image: Gradient } | undefined>(undefined);

  useEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = undefined;
    },
    [],
  );

  const ready =
    prepared !== undefined &&
    prepared.inputs.results === results &&
    prepared.inputs.legend === legend &&
    sameBounds(prepared.inputs.bounds, bounds)
      ? prepared.image
      : undefined;

  useEffect(() => {
    if (results === undefined || ready !== undefined) {
      return;
    }
    let active = true;
    const inputs: Inputs = { results, bounds, legend };
    const store = (image: Gradient) => {
      if (active) {
        setPrepared({ inputs, image });
      }
    };
    const inPlace = () =>
      void import('./gradient.ts').then(({ gradient }) => store(gradient({ cells: results.cells, bounds, legend })));

    if (typeof Worker === 'undefined' || broken.current) {
      inPlace();
      return () => {
        active = false;
      };
    }
    worker.current ??= new Worker(new URL('./gradient.worker.ts', import.meta.url), { type: 'module' });
    const id = ++nextId.current;
    const target = worker.current;
    const onAnswer = (event: MessageEvent<Answer>) => {
      if (event.data.id === id) {
        store(event.data.data);
      }
    };
    const onFailure = (event: Event) => {
      logger.warn('gradient worker failed; preparing on the main thread', {
        error: event instanceof ErrorEvent ? event.message : event.type,
      });
      broken.current = true;
      target.terminate();
      worker.current = undefined;
      inPlace();
    };
    target.addEventListener('message', onAnswer);
    target.addEventListener('error', onFailure);
    target.addEventListener('messageerror', onFailure);
    const request: GradientRequest = { id, cells: results.cells, bounds, legend };
    target.postMessage(request);
    return () => {
      active = false;
      target.removeEventListener('message', onAnswer);
      target.removeEventListener('error', onFailure);
      target.removeEventListener('messageerror', onFailure);
    };
    // bounds by value: the city object is recreated on refetch with the same box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, legend, bounds.west, bounds.south, bounds.east, bounds.north, ready]);

  return ready;
}

function sameBounds(a: BoundingBox, b: BoundingBox): boolean {
  return a.west === b.west && a.south === b.south && a.east === b.east && a.north === b.north;
}
