import type { LegendClass } from '../models/types.ts';

/** Same rows as db/seed/reference/accessibility.sql. */
export const LEGEND: LegendClass[] = [
  {
    code: 'excellent',
    label: 'Transit faster than a car',
    minRatio: 0,
    maxRatio: 1,
    color: '#1a9850',
    sortOrder: 1,
  },
  { code: 'good', label: 'About as fast as a car', minRatio: 1, maxRatio: 1.3, color: '#91cf60', sortOrder: 2 },
  { code: 'fair', label: 'Noticeably slower', minRatio: 1.3, maxRatio: 1.7, color: '#fee08b', sortOrder: 3 },
  { code: 'poor', label: 'About twice as slow', minRatio: 1.7, maxRatio: 2.5, color: '#fc8d59', sortOrder: 4 },
  {
    code: 'very_poor',
    label: 'Two and a half times slower or worse',
    minRatio: 2.5,
    maxRatio: null,
    color: '#d73027',
    sortOrder: 5,
  },
  {
    code: 'unreachable',
    label: 'Not reachable in the time limit',
    minRatio: null,
    maxRatio: null,
    color: '#737373',
    sortOrder: 6,
  },
  {
    code: 'no_transit',
    label: 'No stop within walking distance',
    minRatio: null,
    maxRatio: null,
    color: '#bdbdbd',
    sortOrder: 7,
  },
];
