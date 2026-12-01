// Artifacts served to accessibility (docs/05-algorithms.md#4):
// - timetable of one service date: stops, walking transfers, non-overtaking patterns; trips of
//   the previous day still running after midnight are included with times minus 86 400;
// - hex access: every cell of the feed's city with its centroid and access stops.
// The timetable of a (feed version, date) never changes, so it is built once, gzipped and
// kept in storage; the ETag is the hash of the content.
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { NotFoundError, transaction, UnprocessableError, withSpan, type Database } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import { findHexAccess, findStops, findTransfers, findTripsOfDate } from '../repositories/artifacts.ts';
import { findValidity } from '../repositories/feed-versions.ts';
import { buildPatterns, type Pattern } from './patterns.ts';

const gzipAsync = promisify(gzip);
const USABLE = ['validated', 'active', 'archived'];

export interface Artifact {
  /** gzip-compressed JSON. */
  readonly body: Buffer;
  readonly etag: string;
}

async function pack(value: unknown): Promise<Artifact> {
  const json = Buffer.from(JSON.stringify(value));
  const etag = `"${createHash('sha256').update(json).digest('base64url').slice(0, 27)}"`;
  return { body: await gzipAsync(json, { level: 6 }), etag };
}

async function usableVersion(db: Database, id: number): Promise<{ validFrom: string; validTo: string }> {
  const v = await findValidity(db, id);
  if (v === undefined || !USABLE.includes(v.status) || v.validFrom === null || v.validTo === null) {
    throw new NotFoundError(`Feed version ${id} has no usable timetable.`);
  }
  return { validFrom: v.validFrom, validTo: v.validTo };
}

export interface TimetableArtifact {
  version: 1;
  feedVersionId: number;
  date: string;
  stops: { id: number; lat: number; lon: number }[];
  transfers: [number, number, number][];
  patterns: Pattern[];
}

export async function buildTimetable(db: Database, feedVersionId: number, date: string): Promise<TimetableArtifact> {
  return transaction(db, async (tx) => {
    const trips = await findTripsOfDate(tx, feedVersionId, date);
    const stops = await findStops(tx, feedVersionId);
    const transfers = await findTransfers(tx, feedVersionId);
    const patterns = buildPatterns(
      trips.map((r) => ({
        routeId: r.route_id,
        stops: r.stops,
        times: r.stops.flatMap((_, i) => [r.arr[i] ?? 0, r.dep[i] ?? 0]),
      })),
    );
    return {
      version: 1,
      feedVersionId,
      date,
      stops,
      transfers: transfers.map((r) => [r.from, r.to, r.walkS]),
      patterns,
    };
  });
}

export class ArtifactStore {
  private readonly ctx: AppContext;
  private readonly inFlight = new Map<string, Promise<Artifact>>();

  constructor(ctx: AppContext) {
    this.ctx = ctx;
  }

  /** Timetable artifact of a date inside the feed's validity (built once, then from storage). */
  async timetable(feedVersionId: number, date: string): Promise<Artifact> {
    const version = await usableVersion(this.ctx.db, feedVersionId);
    if (date < version.validFrom || date > version.validTo) {
      throw new UnprocessableError(
        `${date} is outside the validity of feed version ${feedVersionId} (${version.validFrom} to ${version.validTo}).`,
        {
          type: '/problems/date-outside-feed',
        },
      );
    }
    const key = `artifacts/${feedVersionId}/timetable-${date}.json.gz`;
    const pending = this.inFlight.get(key);
    if (pending !== undefined) {
      return pending; // one build per artifact, however many requests ask for it
    }
    const work = (async () => {
      const cached = await this.ctx.storage.getBuffer(key);
      const etagKey = `${key}.etag`;
      const cachedEtag = await this.ctx.storage.getBuffer(etagKey);
      if (cached !== undefined && cachedEtag !== undefined) {
        return { body: cached, etag: cachedEtag.toString('utf8') };
      }
      const started = Date.now();
      const artifact = await withSpan(
        'timetable.build',
        async () => pack(await buildTimetable(this.ctx.db, feedVersionId, date)),
        {
          'feed.version_id': feedVersionId,
        },
      );
      await this.ctx.storage.putBuffer(key, artifact.body);
      await this.ctx.storage.putBuffer(etagKey, Buffer.from(artifact.etag));
      this.ctx.logger.info(
        { feed_version_id: feedVersionId, date, bytes: artifact.body.length, ms: Date.now() - started },
        'timetable artifact built',
      );
      return artifact;
    })().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, work);
    return work;
  }

  /** Cells of the feed's city with centroid and access stops; small, built on request. */
  async hexAccess(feedVersionId: number): Promise<Artifact> {
    await usableVersion(this.ctx.db, feedVersionId);
    const rows = await findHexAccess(this.ctx.db, feedVersionId);
    const first = rows[0];
    if (first === undefined) {
      throw new NotFoundError(`The city of feed version ${feedVersionId} has no grid.`);
    }
    return pack({
      feedVersionId,
      cityCode: first.city_code,
      timezone: first.timezone,
      resolution: first.resolution,
      cells: rows.map((r) => ({
        h3: r.h3,
        lat: r.lat,
        lon: r.lon,
        stops: r.stops.map((s, i) => [s, r.walks[i] ?? 0]),
      })),
    });
  }
}
