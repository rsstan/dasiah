// GTFS import, raw -> staging -> core -> mart:
//   1. feed_versions row `downloading`; download in the background and hash (a local file is hashed
//      at once); the same archive of a source is not imported twice;
//   2. store the zip under raw/<source>/<sha256>.zip; `downloaded`;
//   3. COPY the files into transit_staging; `staged`;
//   4. quality checks on staging; then in ONE transaction promote_feed (typed core tables and
//      quality gates), rebuild_transfers, rebuild_hex_stop_access; `validated`.
// Any failure rolls the current step back, marks the version `failed` with the reason and
// empties its staging rows: nothing of a broken feed reaches the core tables.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConflictError,
  databaseError,
  databaseOf,
  NotFoundError,
  transaction,
  withSpan,
  withTransaction,
} from '@heatmap/common';
import type { AppContext } from '../context.ts';
import {
  deleteFeedVersion,
  failUnfinished,
  findByArchive,
  findSource,
  insertDownloaded,
  insertDownloading,
  markDownloaded,
  markFailed,
  markStaged,
  type FeedSourceRow,
} from '../repositories/feed-versions.ts';
import { checkStaging, clearStaging, promoteFeed, setLocal } from '../repositories/gtfs-import.ts';
import { downloadToFile, hashFile } from './download.ts';
import { stageArchive } from './staging.ts';

export interface ImportStarted {
  readonly feedVersionId: number;
  readonly status: string;
  readonly duplicate: boolean;
  /** Resolves when the background part is over (always resolves; see the version's status). */
  readonly done: Promise<void>;
}

type Source = FeedSourceRow;

/** What the admin sees: the database's own message, not the statement Drizzle wraps it in. */
function failureReason(error: unknown): string {
  const message = databaseError(error)?.message ?? (error instanceof Error ? error.message : String(error));
  return message.slice(0, 2_000);
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

export class Importer {
  private readonly ctx: AppContext;
  private readonly running = new Set<number>();

  constructor(ctx: AppContext) {
    this.ctx = ctx;
  }

  /** Versions left `downloaded` or `staged` by a crash or restart can never finish: mark them failed. */
  async failInterrupted(): Promise<number> {
    return failUnfinished(this.ctx.db, 'import interrupted (service restarted)');
  }

  /** Answers at once; the download and the import run in the background. */
  async importFromUrl(sourceCode: string): Promise<ImportStarted> {
    const source = await this.source(sourceCode);
    this.lock(source);
    let feedVersionId: number;
    let dir: string;
    try {
      dir = await mkdtemp(join(tmpdir(), 'gtfs-'));
      feedVersionId = await insertDownloading(this.ctx.db, source.feedSourceId);
    } catch (error) {
      this.running.delete(source.feedSourceId);
      throw error;
    }
    const done = this.downloadAndProcess(feedVersionId, source, join(dir, 'feed.zip')).finally(async () => {
      this.running.delete(source.feedSourceId);
      await rm(dir, { recursive: true, force: true });
    });
    return { feedVersionId, status: 'downloading', duplicate: false, done };
  }

  private async downloadAndProcess(feedVersionId: number, source: Source, file: string): Promise<void> {
    const { logger, config } = this.ctx;
    try {
      logger.info({ source: source.code, feed_version_id: feedVersionId }, 'downloading feed');
      const started = Date.now();
      const { sha256, bytes } = await downloadToFile(source.url, file, {
        timeoutMs: config.DOWNLOAD_TIMEOUT_MS,
        maxBytes: config.MAX_DOWNLOAD_BYTES,
        logger,
      });
      logger.info({ source: source.code, bytes, ms: Date.now() - started }, 'feed downloaded');
      const existing = await this.sameArchive(source, sha256);
      if (existing !== undefined) {
        throw new ImportError(
          `Nothing new: the same archive as version ${existing.feedVersionId} (${existing.status}).`,
        );
      }
      const key = `raw/${source.code}/${sha256.toString('hex')}.zip`;
      await this.ctx.storage.putFile(key, file);
      await markDownloaded(this.ctx.db, feedVersionId, sha256, key);
      logger.info({ source: source.code, feed_version_id: feedVersionId, bytes }, 'feed registered');
    } catch (error) {
      const reason = failureReason(error);
      logger.warn({ source: source.code, feed_version_id: feedVersionId, err: error }, 'feed not imported');
      await this.markFailed(feedVersionId, reason);
      return;
    }
    await this.process(feedVersionId, source, file);
  }

  /** The usable version of this archive, if it was imported before; a failed attempt is removed. */
  private async sameArchive(
    source: Source,
    sha256: Buffer,
  ): Promise<{ feedVersionId: number; status: string } | undefined> {
    const existing = await findByArchive(this.ctx.db, source.feedSourceId, sha256);
    if (existing === undefined) {
      return undefined;
    }
    if (existing.status !== 'failed') {
      return existing;
    }
    // A failed attempt of the same archive is replaced (it left nothing in the core tables).
    await deleteFeedVersion(this.ctx.db, existing.feedVersionId);
    return undefined;
  }

  private lock(source: Source): void {
    if (this.running.has(source.feedSourceId)) {
      throw new ConflictError(`An import of ${source.code} is already running.`, { type: '/problems/import-running' });
    }
    this.running.add(source.feedSourceId);
  }

  async importFromFile(sourceCode: string, path: string): Promise<ImportStarted> {
    const source = await this.source(sourceCode);
    return this.withArchive(
      source,
      async (file) => {
        const { copyFile } = await import('node:fs/promises');
        await copyFile(path, file);
        return hashFile(file);
      },
      path,
    );
  }

  private async source(code: string): Promise<Source> {
    const source = await findSource(this.ctx.db, code);
    if (source === undefined) {
      throw new NotFoundError(`Unknown feed source ${code}.`);
    }
    return source;
  }

  private async withArchive(
    source: Source,
    fetch: (file: string) => Promise<{ sha256: Buffer; bytes: number }>,
    origin?: string,
  ): Promise<ImportStarted> {
    this.lock(source);
    const dir = await mkdtemp(join(tmpdir(), 'gtfs-'));
    const file = join(dir, 'feed.zip');
    let handedOver = false;
    try {
      const { sha256, bytes } = await fetch(file);
      const registered = await this.register(source, sha256, file, origin);
      if (registered.duplicate) {
        this.ctx.logger.info(
          { source: source.code, feed_version_id: registered.feedVersionId },
          'same archive as before, nothing to import',
        );
        return { ...registered, done: Promise.resolve() };
      }
      this.ctx.logger.info(
        { source: source.code, feed_version_id: registered.feedVersionId, bytes },
        'feed registered',
      );
      handedOver = true;
      const done = this.process(registered.feedVersionId, source, file).finally(async () => {
        this.running.delete(source.feedSourceId);
        await rm(dir, { recursive: true, force: true });
      });
      return { ...registered, done };
    } finally {
      if (!handedOver) {
        this.running.delete(source.feedSourceId);
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  private async register(
    source: Source,
    sha256: Buffer,
    file: string,
    origin: string | undefined,
  ): Promise<{ feedVersionId: number; status: string; duplicate: boolean }> {
    const existing = await this.sameArchive(source, sha256);
    if (existing !== undefined) {
      return { ...existing, duplicate: true };
    }
    const key = `raw/${source.code}/${sha256.toString('hex')}.zip`;
    await this.ctx.storage.putFile(key, file);
    const row = await insertDownloaded(this.ctx.db, source.feedSourceId, sha256, key);
    if (origin !== undefined) {
      this.ctx.logger.info({ feed_version_id: row.feedVersionId, file: origin }, 'imported from a local file');
    }
    return { ...row, duplicate: false };
  }

  private async process(feedVersionId: number, source: Source, file: string): Promise<void> {
    const { logger, pool, db, config } = this.ctx;
    const timings: Record<string, number> = {};
    const timed = async <T>(step: string, fn: () => Promise<T>): Promise<T> => {
      const started = Date.now();
      try {
        return await withSpan(`gtfs.${step}`, fn, { 'feed.version_id': feedVersionId });
      } finally {
        timings[`${step}_ms`] = Date.now() - started;
      }
    };
    try {
      const staged = await timed('copy', () =>
        // COPY needs the driver's connection; the rest of the transaction goes through Drizzle on it.
        withTransaction(pool, async (client) => {
          const tx = databaseOf(client);
          await setLocal(tx, 'statement_timeout', String(config.IMPORT_STATEMENT_TIMEOUT_MS));
          const counts = await stageArchive(client, feedVersionId, file);
          await markStaged(tx, feedVersionId);
          return counts;
        }),
      );
      logger.info({ feed_version_id: feedVersionId, staged }, 'feed staged');

      await timed('checks', () => this.checkStaging(feedVersionId, source));

      const core = await timed('promote', () =>
        transaction(db, async (tx) => {
          await setLocal(tx, 'statement_timeout', String(config.IMPORT_STATEMENT_TIMEOUT_MS));
          await setLocal(tx, 'work_mem', '128MB');
          return promoteFeed(tx, feedVersionId);
        }),
      );
      logger.info({ feed_version_id: feedVersionId, source: source.code, rows: core, ...timings }, 'feed validated');
    } catch (error) {
      const reason = failureReason(error);
      logger.error(
        { feed_version_id: feedVersionId, source: source.code, err: error, ...timings },
        'feed import failed',
      );
      await this.markFailed(feedVersionId, reason);
    }
  }

  /** Checks of docs/05-algorithms.md that promote_feed does not do: warnings, failure above a threshold. */
  private async checkStaging(feedVersionId: number, source: Source): Promise<void> {
    const check = await checkStaging(this.ctx.db, feedVersionId, source.cityId);
    const share = check.stops === 0 ? 0 : check.outside / check.stops;
    if (check.outside > 0 || check.shortTrips > 0) {
      this.ctx.logger.warn(
        {
          feed_version_id: feedVersionId,
          stops: check.stops,
          stops_outside_city: check.outside,
          trips_with_one_stop: check.shortTrips,
        },
        'feed quality warnings',
      );
    }
    if (share > this.ctx.config.MAX_STOPS_OUTSIDE_SHARE) {
      throw new ImportError(
        `${check.outside} of ${check.stops} stops lie outside the city bounds (more than ${this.ctx.config.MAX_STOPS_OUTSIDE_SHARE * 100} %): wrong feed for this city?`,
      );
    }
  }

  private async markFailed(feedVersionId: number, reason: string): Promise<void> {
    try {
      await transaction(this.ctx.db, async (tx) => {
        await clearStaging(tx, feedVersionId);
        await markFailed(tx, feedVersionId, reason);
      });
    } catch (error) {
      this.ctx.logger.error(
        { feed_version_id: feedVersionId, err: error },
        'could not mark the feed version as failed',
      );
    }
  }
}
