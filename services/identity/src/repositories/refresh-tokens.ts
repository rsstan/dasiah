// Refresh tokens (identity.refresh_tokens): only the SHA-256 of a token is stored.
import type { Database } from '@heatmap/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { refreshTokens } from './schema.ts';

export interface StoredRefreshToken {
  readonly tokenId: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedBy: string | null;
}

const STORED = {
  tokenId: refreshTokens.tokenId,
  userId: refreshTokens.userId,
  expiresAt: refreshTokens.expiresAt,
  revokedAt: refreshTokens.revokedAt,
  replacedBy: refreshTokens.replacedBy,
};

export async function insertRefreshToken(
  db: Database,
  token: { userId: string; hash: Buffer; ttlS: number; userAgent: string | null; ip: string | null },
): Promise<string> {
  const [row] = await db
    .insert(refreshTokens)
    .values({
      userId: token.userId,
      tokenHash: token.hash,
      expiresAt: sql`now() + make_interval(secs => ${token.ttlS})`,
      userAgent: token.userAgent,
      ip: token.ip,
    })
    .returning({ tokenId: refreshTokens.tokenId });
  if (row === undefined) {
    throw new Error('the new refresh token was not returned');
  }
  return row.tokenId;
}

/** Locks the token row for the rest of the transaction (rotation is serialised per token). */
export async function findRefreshTokenForUpdate(db: Database, hash: Buffer): Promise<StoredRefreshToken | undefined> {
  const [row] = await db.select(STORED).from(refreshTokens).where(eq(refreshTokens.tokenHash, hash)).for('update');
  return row;
}

/** The same as findRefreshTokenForUpdate, by id (the successor of a rotated token). */
export async function findRefreshTokenByIdForUpdate(
  db: Database,
  tokenId: string,
): Promise<StoredRefreshToken | undefined> {
  const [row] = await db.select(STORED).from(refreshTokens).where(eq(refreshTokens.tokenId, tokenId)).for('update');
  return row;
}

export async function markReplaced(db: Database, tokenId: string, replacedBy: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: sql`now()`, replacedBy })
    .where(eq(refreshTokens.tokenId, tokenId));
}

/** Revokes one live token of a user (logout). */
export async function revokeRefreshToken(db: Database, userId: string, hash: Buffer): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(refreshTokens.tokenHash, hash), eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
}

/** Revokes every live token of a user; returns how many. */
export async function revokeAllRefreshTokens(db: Database, userId: string): Promise<number> {
  const revoked = await db
    .update(refreshTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)))
    .returning({ tokenId: refreshTokens.tokenId });
  return revoked.length;
}
