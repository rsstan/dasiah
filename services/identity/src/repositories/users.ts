// Accounts (identity.users). Queries on schema identity only.
import type { Database } from '@heatmap/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { roles, users } from './schema.ts';
import type { Role } from '@heatmap/contracts';

export interface UserRecord {
  readonly userId: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly displayName: string | null;
  readonly role: Role;
  readonly locale: string;
  readonly createdAt: Date;
  readonly deletedAt: Date | null;
}

function selectUsers(db: Database) {
  return db
    .select({
      userId: users.userId,
      email: users.email,
      passwordHash: users.passwordHash,
      displayName: users.displayName,
      role: sql<Role>`${roles.code}`,
      locale: users.locale,
      createdAt: users.createdAt,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .innerJoin(roles, eq(roles.roleId, users.roleId));
}

/** Case-insensitive (citext); deleted accounts are not returned. */
export async function findActiveUserByEmail(db: Database, email: string): Promise<UserRecord | undefined> {
  const [user] = await selectUsers(db).where(and(eq(users.email, email), isNull(users.deletedAt)));
  return user;
}

export async function findUserById(db: Database, userId: string): Promise<UserRecord | undefined> {
  const [user] = await selectUsers(db).where(eq(users.userId, userId));
  return user;
}

export async function insertUser(
  db: Database,
  user: { email: string; passwordHash: string; displayName: string | null; locale: string | undefined },
): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      email: user.email,
      passwordHash: user.passwordHash,
      displayName: user.displayName,
      ...(user.locale === undefined ? {} : { locale: user.locale }),
    })
    .returning({ userId: users.userId });
  if (row === undefined) {
    throw new Error('the new user was not returned');
  }
  return row.userId;
}

/** Returns false when the account does not exist or is deleted. */
export async function updateProfile(
  db: Database,
  userId: string,
  changes: { displayName?: string | null; locale?: string },
): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({
      ...(changes.displayName === undefined ? {} : { displayName: changes.displayName }),
      ...(changes.locale === undefined ? {} : { locale: changes.locale }),
    })
    .where(and(eq(users.userId, userId), isNull(users.deletedAt)))
    .returning({ userId: users.userId });
  return updated.length > 0;
}

export async function updatePasswordHash(db: Database, userId: string, passwordHash: string): Promise<void> {
  await db.update(users).set({ passwordHash }).where(eq(users.userId, userId));
}

/** identity.anonymize_user: scrubs personal data, ends sessions, writes identity.user.deleted.v1 to the outbox. */
export async function anonymizeUser(db: Database, userId: string): Promise<void> {
  await db.execute(sql`CALL identity.anonymize_user(${userId}::uuid)`);
}
