// Feed versions for the admin API: list, one version, activation.
import { ConflictError, NotFoundError, transaction, ValidationError } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import { forgetCities } from './cities.ts';
import {
  activateFeed,
  findFeedVersion,
  findFeedVersions,
  lockForActivation,
  type FeedVersionRow,
} from '../repositories/feed-versions.ts';

export interface FeedVersionView {
  feedVersionId: number;
  sourceCode: string;
  cityCode: string;
  status: string;
  /** null until the archive is downloaded. */
  sha256: string | null;
  fetchedAt: string;
  validFrom: string | null;
  validTo: string | null;
  activatedAt: string | null;
  archivedAt: string | null;
  errorMessage: string | null;
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

function toView(row: FeedVersionRow): FeedVersionView {
  return {
    ...row,
    fetchedAt: row.fetchedAt.toISOString(),
    activatedAt: iso(row.activatedAt),
    archivedAt: iso(row.archivedAt),
  };
}

const encodeCursor = (id: number): string => Buffer.from(`fv:${id}`).toString('base64url');

function decodeCursor(cursor: string): number {
  const match = /^fv:(\d+)$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (match?.[1] === undefined) {
    throw new ValidationError('The cursor is not valid.', {
      errors: [{ path: '/query/cursor', message: 'unknown cursor' }],
    });
  }
  return Number(match[1]);
}

export async function listFeedVersions(
  ctx: AppContext,
  query: { source?: string; status?: string; limit?: number; cursor?: string },
): Promise<{ items: FeedVersionView[]; nextCursor: string | null }> {
  const limit = query.limit ?? 20;
  const rows = await findFeedVersions(
    ctx.db,
    {
      ...(query.source === undefined ? {} : { source: query.source }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.cursor === undefined ? {} : { before: decodeCursor(query.cursor) }),
    },
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toView),
    nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last.feedVersionId) : null,
  };
}

export async function getFeedVersion(ctx: AppContext, id: number): Promise<FeedVersionView> {
  const row = await findFeedVersion(ctx.db, id);
  if (row === undefined) {
    throw new NotFoundError(`Feed version ${id} does not exist.`);
  }
  return toView(row);
}

/**
 * Makes a validated version the active one of its source. transit.activate_feed archives the
 * previous version, activates this one, writes transit.feed.activated.v1 to the outbox and
 * refreshes the coverage view, in one transaction.
 */
export async function activateFeedVersion(ctx: AppContext, id: number): Promise<FeedVersionView> {
  await transaction(ctx.db, async (tx) => {
    const version = await lockForActivation(tx, id);
    if (version === undefined) {
      throw new NotFoundError(`Feed version ${id} does not exist.`);
    }
    if (version.status !== 'validated') {
      throw new ConflictError(`Feed version ${id} is ${version.status}; only a validated version can be activated.`, {
        type: '/problems/feed-not-validated',
      });
    }
    if (!version.hasAccess) {
      throw new ConflictError(`Feed version ${id} has no stop within walking distance of any cell of the city grid.`, {
        type: '/problems/feed-without-grid',
      });
    }
    await activateFeed(tx, id);
  });
  ctx.outbox.wake();
  await forgetCities(ctx); // the active feed of the city changed
  ctx.logger.info({ feed_version_id: id }, 'feed version activated');
  return getFeedVersion(ctx, id);
}
