// Feed sources and feed versions: listing for the admin API, registration and status changes of
// an import, activation.
import type { Database } from '@heatmap/common';
import { and, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { cities, feedSources, feedVersions, type FeedStatus } from './schema.ts';

export interface FeedSourceRow {
  readonly feedSourceId: number;
  readonly code: string;
  readonly url: string;
  readonly cityId: number;
}

export interface FeedVersionRow {
  readonly feedVersionId: number;
  readonly sourceCode: string;
  readonly cityCode: string;
  readonly status: string;
  readonly sha256: string | null;
  readonly fetchedAt: Date;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly activatedAt: Date | null;
  readonly archivedAt: Date | null;
  readonly errorMessage: string | null;
}

export interface FeedVersionFilter {
  readonly source?: string;
  readonly status?: string;
  /** Only versions with a smaller id (keyset pagination). */
  readonly before?: number;
}

function selectVersions(db: Database, where: SQL | undefined) {
  return db
    .select({
      feedVersionId: feedVersions.feedVersionId,
      sourceCode: feedSources.code,
      cityCode: cities.code,
      status: feedVersions.status,
      sha256: sql<string | null>`encode(${feedVersions.sha256}, 'hex')`,
      fetchedAt: feedVersions.fetchedAt,
      validFrom: feedVersions.validFrom,
      validTo: feedVersions.validTo,
      activatedAt: feedVersions.activatedAt,
      archivedAt: feedVersions.archivedAt,
      errorMessage: feedVersions.errorMessage,
    })
    .from(feedVersions)
    .innerJoin(feedSources, eq(feedSources.feedSourceId, feedVersions.feedSourceId))
    .innerJoin(cities, eq(cities.cityId, feedSources.cityId))
    .where(where);
}

/** Newest first; `limit` rows at most. */
export function findFeedVersions(db: Database, filter: FeedVersionFilter, limit: number): Promise<FeedVersionRow[]> {
  return selectVersions(
    db,
    and(
      filter.source === undefined ? undefined : eq(feedSources.code, filter.source),
      filter.status === undefined ? undefined : eq(feedVersions.status, filter.status as FeedStatus),
      filter.before === undefined ? undefined : lt(feedVersions.feedVersionId, filter.before),
    ),
  )
    .orderBy(desc(feedVersions.feedVersionId))
    .limit(limit);
}

export async function findFeedVersion(db: Database, id: number): Promise<FeedVersionRow | undefined> {
  const rows = await selectVersions(db, eq(feedVersions.feedVersionId, id)).limit(1);
  return rows[0];
}

/** Locks the version for activation; tells whether any cell of the grid can reach one of its stops. */
export async function lockForActivation(
  db: Database,
  id: number,
): Promise<{ status: string; hasAccess: boolean } | undefined> {
  const rows = await db
    .select({
      status: feedVersions.status,
      hasAccess: sql<boolean>`EXISTS (SELECT 1 FROM transit.hex_stop_access a
                                       WHERE a.feed_version_id = ${feedVersions.feedVersionId})`,
    })
    .from(feedVersions)
    .where(eq(feedVersions.feedVersionId, id))
    .for('update');
  return rows[0];
}

/** transit.activate_feed: archive the previous version, activate this one, outbox event, coverage. */
export async function activateFeed(db: Database, id: number): Promise<void> {
  await db.execute(sql`SELECT set_config('statement_timeout', '120000', true)`);
  await db.execute(sql`CALL transit.activate_feed(${id})`);
}

export async function findSource(db: Database, code: string): Promise<FeedSourceRow | undefined> {
  const rows = await db
    .select({
      feedSourceId: feedSources.feedSourceId,
      code: feedSources.code,
      url: feedSources.url,
      cityId: feedSources.cityId,
    })
    .from(feedSources)
    .where(eq(feedSources.code, code))
    .limit(1);
  return rows[0];
}

/** A version whose archive is still to be downloaded. */
export async function insertDownloading(db: Database, feedSourceId: number): Promise<number> {
  const rows = await db
    .insert(feedVersions)
    .values({ feedSourceId, status: 'downloading' })
    .returning({ feedVersionId: feedVersions.feedVersionId });
  const row = rows[0];
  if (row === undefined) {
    throw new Error('the feed version was not inserted');
  }
  return row.feedVersionId;
}

/** A version whose archive is already stored (status `downloaded`). */
export async function insertDownloaded(
  db: Database,
  feedSourceId: number,
  sha256: Buffer,
  storageKey: string,
): Promise<{ feedVersionId: number; status: string }> {
  const rows = await db
    .insert(feedVersions)
    .values({ feedSourceId, sha256, storageKey })
    .returning({ feedVersionId: feedVersions.feedVersionId, status: feedVersions.status });
  const row = rows[0];
  if (row === undefined) {
    throw new Error('the feed version was not inserted');
  }
  return row;
}

export async function markDownloaded(db: Database, id: number, sha256: Buffer, storageKey: string): Promise<void> {
  await db
    .update(feedVersions)
    .set({ sha256, storageKey, status: 'downloaded' })
    .where(eq(feedVersions.feedVersionId, id));
}

export async function markStaged(db: Database, id: number): Promise<void> {
  await db.update(feedVersions).set({ status: 'staged' }).where(eq(feedVersions.feedVersionId, id));
}

export async function markFailed(db: Database, id: number, reason: string): Promise<void> {
  await db
    .update(feedVersions)
    .set({ status: 'failed', errorMessage: reason })
    .where(eq(feedVersions.feedVersionId, id));
}

/** Versions an import left half-way (a crash or restart) are marked failed; returns how many. */
export async function failUnfinished(db: Database, reason: string): Promise<number> {
  const rows = await db
    .update(feedVersions)
    .set({ status: 'failed', errorMessage: reason })
    .where(inArray(feedVersions.status, ['downloading', 'downloaded', 'staged']))
    .returning({ id: feedVersions.feedVersionId });
  return rows.length;
}

/** The version of the same archive of a source, if any. */
export async function findByArchive(
  db: Database,
  feedSourceId: number,
  sha256: Buffer,
): Promise<{ feedVersionId: number; status: string } | undefined> {
  const rows = await db
    .select({ feedVersionId: feedVersions.feedVersionId, status: feedVersions.status })
    .from(feedVersions)
    .where(and(eq(feedVersions.feedSourceId, feedSourceId), eq(feedVersions.sha256, sha256)))
    .limit(1);
  return rows[0];
}

export async function deleteFeedVersion(db: Database, id: number): Promise<void> {
  await db.delete(feedVersions).where(eq(feedVersions.feedVersionId, id));
}

export interface ValidityRow {
  readonly status: string;
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

export async function findValidity(db: Database, id: number): Promise<ValidityRow | undefined> {
  const rows = await db
    .select({ status: feedVersions.status, validFrom: feedVersions.validFrom, validTo: feedVersions.validTo })
    .from(feedVersions)
    .where(eq(feedVersions.feedVersionId, id))
    .limit(1);
  return rows[0];
}
