// Web Worker: the heatmap image of the gradient view (gradient.ts). Smoothing a city-size grid
// takes a few hundred milliseconds, which would otherwise block the page.
import { gradient, type GradientRequest } from './gradient.ts';

self.onmessage = (event: MessageEvent<GradientRequest>) => {
  const data = gradient(event.data);
  // The pixels are handed over, not copied.
  self.postMessage({ id: event.data.id, data }, { transfer: [data.pixels.buffer] });
};
