// Feed versions whose timetable is loaded; the current one per city (a trigger clears the previous).
import type { Database } from '@heatmap/common';
import { sql } from 'drizzle-orm';
import { feedSnapshots } from './schema.ts';

export interface SnapshotRecord {
  readonly feedVersionId: number;
  readonly cityCode: string;
  readonly validFrom: string;
  readonly validTo: string;
}

/** Records a loaded snapshot as the current one of its city. */
export async function recordSnapshot(db: Database, s: SnapshotRecord): Promise<void> {
  await db
    .insert(feedSnapshots)
    .values({
      feedVersionId: s.feedVersionId,
      cityCode: s.cityCode,
      validFrom: s.validFrom,
      validTo: s.validTo,
      isCurrent: true,
    })
    .onConflictDoUpdate({ target: feedSnapshots.feedVersionId, set: { isCurrent: true, loadedAt: sql`now()` } });
}
