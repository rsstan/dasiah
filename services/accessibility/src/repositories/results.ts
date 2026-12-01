// What the map shows: the legend (ratio classes) and the cells of a finished calculation.
import type { Database } from '@heatmap/common';
import { asc, eq } from 'drizzle-orm';
import { calculationResultsView, ratioClasses } from './schema.ts';

export function findLegend(db: Database) {
  return db.select().from(ratioClasses).orderBy(asc(ratioClasses.sortOrder));
}

export function findResults(db: Database, calculationId: string) {
  return db
    .select({
      h3Index: calculationResultsView.h3Index,
      transitS: calculationResultsView.transitS,
      carS: calculationResultsView.carS,
      ratio: calculationResultsView.ratio,
      classCode: calculationResultsView.classCode,
    })
    .from(calculationResultsView)
    .where(eq(calculationResultsView.calculationId, calculationId))
    .orderBy(asc(calculationResultsView.h3Index));
}
