// Search history of the signed-in user (the latest 50 are kept by a trigger), and the event
// handlers that fill and erase it.
import { databaseOf, ValidationError, type EventHandlers, type Logger } from '@heatmap/common';
import type { AppContext } from '../context.ts';
import { eraseUser, findHistory, recordSearch } from '../repositories/history.ts';

export interface HistoryPage {
  items: { calculationId: string; cityCode: string; originH3: string; createdAt: string }[];
  nextCursor: string | null;
}

const encode = (at: Date, id: number): string => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');

function decode(cursor: string): [string, number] {
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (at === undefined || id === undefined || Number.isNaN(Date.parse(at)) || !/^\d+$/.test(id)) {
    throw new ValidationError('The cursor is not valid.', {
      errors: [{ path: '/query/cursor', message: 'unknown cursor' }],
    });
  }
  return [at, Number(id)];
}

export async function listHistory(ctx: AppContext, userId: string, limit = 20, cursor?: string): Promise<HistoryPage> {
  const after = cursor === undefined ? undefined : decode(cursor);
  const rows = await findHistory(
    ctx.db,
    userId,
    limit + 1,
    after === undefined ? undefined : { createdAt: after[0], historyId: after[1] },
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      calculationId: r.calculationId,
      cityCode: r.cityCode,
      originH3: r.originH3,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > limit && last !== undefined ? encode(last.createdAt, last.historyId) : null,
  };
}

/** Consumers (inbox transaction provided by EventConsumer). */
export function eventHandlers(logger: Logger): EventHandlers {
  return {
    'accessibility.calculation.completed.v1': async (event, tx) => {
      const { userId, calculationId, cityCode, originH3 } = event.data;
      if (userId === null) {
        return; // anonymous request: nothing is kept
      }
      await recordSearch(databaseOf(tx), { userId, calculationId, cityCode, originH3, at: event.time });
    },
    'identity.user.deleted.v1': async (event, tx) => {
      const removed = await eraseUser(databaseOf(tx), event.data.userId);
      logger.info({ user_id: event.data.userId, removed }, 'user data erased');
    },
  };
}
