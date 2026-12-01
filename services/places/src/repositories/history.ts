// Search history (places.search_history); the trigger keeps the latest 50 per user.
import type { Database } from '@heatmap/common';
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import { searchHistory } from './schema.ts';

export interface HistoryRecord {
  historyId: number;
  calculationId: string;
  cityCode: string;
  originH3: string;
  createdAt: Date;
}

/** Newest first; `after` continues a page (keyset on created_at, history_id). */
export async function findHistory(
  db: Database,
  userId: string,
  limit: number,
  after?: { createdAt: string; historyId: number },
): Promise<HistoryRecord[]> {
  const before =
    after === undefined
      ? undefined
      : or(
          lt(searchHistory.createdAt, sql`${after.createdAt}::timestamptz`),
          and(
            eq(searchHistory.createdAt, sql`${after.createdAt}::timestamptz`),
            lt(searchHistory.historyId, after.historyId),
          ),
        );
  return db
    .select({
      historyId: searchHistory.historyId,
      calculationId: searchHistory.calculationId,
      cityCode: searchHistory.cityCode,
      originH3: searchHistory.originH3,
      createdAt: searchHistory.createdAt,
    })
    .from(searchHistory)
    .where(and(eq(searchHistory.userId, userId), before))
    .orderBy(desc(searchHistory.createdAt), desc(searchHistory.historyId))
    .limit(limit);
}

/** Records a map the user asked for; asking again moves it to the top. */
export async function recordSearch(
  db: Database,
  entry: { userId: string; calculationId: string; cityCode: string; originH3: string; at: string },
): Promise<void> {
  await db
    .insert(searchHistory)
    .values({
      userId: entry.userId,
      calculationId: entry.calculationId,
      cityCode: entry.cityCode,
      originH3: entry.originH3,
      createdAt: sql`${entry.at}::timestamptz`,
    })
    .onConflictDoUpdate({
      target: [searchHistory.userId, searchHistory.calculationId],
      set: { createdAt: sql`excluded.created_at` },
    });
}

/** places.erase_user: removes the user's places and history; returns how many rows. */
export async function eraseUser(db: Database, userId: string): Promise<number> {
  const result = await db.execute<{ removed: number }>(sql`SELECT places.erase_user(${userId}::uuid) AS removed`);
  return Number(result.rows[0]?.removed ?? 0);
}
